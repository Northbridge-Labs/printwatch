from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from threading import Barrier
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from apps.accounts.infrastructure.models import User
from apps.jobs.domain.records import IngestResult, PersistedJobRecord
from apps.jobs.infrastructure.models import PrintJob
from apps.jobs.services.pipeline import PipelineContext, build_default_pipeline
from apps.printers.infrastructure.models import Department, Printer
from apps.quotas.api.serializers import QuotaRuleSerializer
from apps.quotas.infrastructure.aggregators import DjangoJobsAggregator
from apps.quotas.infrastructure.models import QuotaRule
from apps.quotas.infrastructure.repositories import (
    DjangoQuotaRuleRepository,
    DjangoQuotaUsageRepository,
)
from apps.quotas.services.quotas import QuotaService
from django.core.cache import cache
from django.db import close_old_connections, connection
from django.test import override_settings
from rest_framework.test import APIClient

pytestmark = pytest.mark.django_db


@pytest.fixture
def client():
    return APIClient(HTTP_X_INGEST_TOKEN="secret")


@pytest.fixture
def payload():
    return {
        "event_id": str(uuid4()), "printer": "P", "username": "alice",
        "pages": 3, "copies": 2, "submitted_at": datetime.now(UTC).isoformat(),
        "document_name": "doc", "raw": {"key": "value"},
    }


@override_settings(INGEST_SERVICE_TOKEN="")
def test_empty_token_is_rejected(client, payload):
    for path in ("/api/ingest/windows/policy", "/api/ingest/windows/jobs",
                 "/api/ingest/jobs"):
        response = client.get(path, HTTP_X_INGEST_TOKEN="") if path.endswith("policy") else client.post(
            path, payload, format="json", HTTP_X_INGEST_TOKEN=""
        )
        assert response.status_code == 401


@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_internal_policy_sync_is_not_limited_by_public_user_throttle(client):
    for _ in range(65):
        assert client.get("/api/ingest/windows/policy").status_code == 200


@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_invalid_ingest_tokens_are_throttled(client):
    cache.clear()
    try:
        for _ in range(60):
            assert client.get("/api/ingest/windows/policy", HTTP_X_INGEST_TOKEN="wrong").status_code == 401
        assert client.get("/api/ingest/windows/policy", HTTP_X_INGEST_TOKEN="wrong").status_code == 429
    finally:
        cache.clear()


@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_job_retry_conflict_and_atomic_failure(client, payload):
    user = User.objects.create_user(email="alice@example.com", username="alice")
    Printer.objects.create(name="P", cost_per_page_bw=Decimal("0.1000"))
    with patch("apps.jobs.services.pipeline.QuotaCheckStep.handle") as pipeline:
        first = client.post("/api/ingest/windows/jobs", payload, format="json")
        second = client.post("/api/ingest/windows/jobs", payload, format="json")
        conflict = client.post("/api/ingest/windows/jobs", {**payload, "pages": 4}, format="json")
    assert (first.status_code, second.status_code, conflict.status_code) == (201, 200, 409)
    assert pipeline.call_count == 1
    job = PrintJob.objects.get()
    assert str(job.uuid) == payload["event_id"]
    assert job.user_id == user.id and job.cost == Decimal("0.6000")
    with patch("apps.jobs.services.pipeline.QuotaCheckStep.handle", side_effect=RuntimeError("failed")):
        with pytest.raises(RuntimeError):
            client.post("/api/ingest/windows/jobs", {**payload, "event_id": str(uuid4()),
                                                     "printer": "new"}, format="json")
    assert PrintJob.objects.count() == 1
    assert not Printer.objects.filter(name="new").exists()
    assert client.post("/api/ingest/windows/jobs", {**payload, "raw": {}}, format="json").status_code == 409
    assert client.post("/api/ingest/windows/jobs", {**payload, "event_id": "bad"}, format="json").status_code == 400
    assert client.post("/api/ingest/windows/jobs", {**payload, "extra": 1}, format="json").status_code == 400
    assert client.post("/api/ingest/windows/jobs", payload, format="json", HTTP_X_INGEST_TOKEN="wrong").status_code == 401


@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_cups_policy_and_idempotent_ingestion(client, payload):
    User.objects.create_user(email="alice@example.com", username="alice")
    Printer.objects.create(name="P")
    payload.update(source="cups", raw={"cups_job_id": "42"})
    assert client.get("/api/ingest/cups/policy").json()["schema_version"] == 1
    with patch("apps.jobs.services.pipeline.QuotaCheckStep.handle"):
        first = client.post("/api/ingest/cups/jobs", payload, format="json")
        retry = client.post("/api/ingest/cups/jobs", payload, format="json")
        conflict = client.post("/api/ingest/cups/jobs", {**payload, "pages": 4}, format="json")
        wrong_source = client.post("/api/ingest/cups/jobs", {**payload, "source": "windows"}, format="json")
    assert (first.status_code, retry.status_code, conflict.status_code, wrong_source.status_code) == (201, 200, 409, 400)
    assert PrintJob.objects.get().source == "cups"
    assert client.get("/api/ingest/cups/policy").json()["usage"][0]["pages"] == 6


@pytest.mark.django_db(transaction=True)
@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_concurrent_retries_persist_once(payload):
    if connection.vendor != "postgresql":
        pytest.skip("Requires PostgreSQL row-level concurrency")
    from apps.jobs.infrastructure.repositories import DjangoJobRepository

    Printer.objects.create(name="P")
    barrier = Barrier(2, timeout=10)
    original = DjangoJobRepository.save

    def synchronized_save(self, *args, **kwargs):
        barrier.wait()
        return original(self, *args, **kwargs)

    def post():
        close_old_connections()
        try:
            return APIClient(HTTP_X_INGEST_TOKEN="secret").post(
                "/api/ingest/windows/jobs", payload, format="json"
            ).status_code
        finally:
            close_old_connections()

    with patch.object(DjangoJobRepository, "save", synchronized_save), \
            patch("apps.jobs.services.pipeline.QuotaCheckStep.handle"):
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(lambda _: post(), range(2)))
    assert sorted(statuses) == [200, 201]
    assert PrintJob.objects.filter(uuid=payload["event_id"]).count() == 1


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("source", ["windows", "cups"])
def test_agent_pipeline_dispatches_after_commit_only(source):
    from django.db import transaction

    job = PersistedJobRecord(
        id=1, uuid=uuid4(), job_type="print", source=source,
        user_id=1, printer_id=1, printer_name="P", username="alice",
        document_name="doc", pages=1, copies=1, color=False, duplex=False,
        submitted_at=datetime.now(UTC), cost=Decimal("0"), flags=[],
    )
    quota, alert = Mock(), Mock()
    with patch("apps.quotas.tasks.evaluate_quota_for_job.delay", quota), \
            patch("apps.alerts.tasks.evaluate_alerts_for_job.delay", alert):
        with transaction.atomic():
            build_default_pipeline().handle(PipelineContext(job, IngestResult(job)))
            quota.assert_not_called()
            alert.assert_not_called()
        quota.assert_called_once_with(1, 1)
        alert.assert_called_once_with(1)
        quota.reset_mock()
        alert.reset_mock()
        with transaction.atomic():
            build_default_pipeline().handle(PipelineContext(job, IngestResult(job)))
            transaction.set_rollback(True)
        quota.assert_not_called()
        alert.assert_not_called()


@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_policy_snapshot_uses_utc_month_and_counts_copies(client):
    department = Department.objects.create(name="D")
    user = User.objects.create_user(email="a@example.com", username=None, department=department)
    other = User.objects.create_user(email="b@example.com", username="bob")
    Printer.objects.create(name="P", cost_per_page_bw=Decimal("0.1250"), cost_per_page_color=Decimal("0.5000"))
    now = datetime.now(UTC)
    rule = QuotaRule.objects.create(
        scope="department", department=department, period="daily",
        page_limit=7, cost_limit=0, active_from=now.date() + timedelta(days=100),
    )
    user_rule = QuotaRule.objects.create(
        scope="user", user=user, period="monthly", page_limit=0, cost_limit=2,
        active_from=now.date(), active_until=now.date(),
    )
    first = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    def job(at, kind, pages, copies, cost, user_id=user.id):
        PrintJob.objects.create(
            uuid=uuid4(), source="windows", job_type=kind, user_id=user_id,
            username="a", printer_name="P", submitted_at=at, pages=pages,
            copies=copies, cost=cost,
        )
    job(first, "print", 3, 2, "0.7500")
    job(first, "copy", 2, 3, "1.0000")
    job(first, "scan", 99, 1, "10.0000")
    job(first - timedelta(seconds=1), "print", 99, 1, "10.0000")
    next_month = first.replace(year=first.year + 1, month=1) if first.month == 12 else first.replace(month=first.month + 1)
    job(next_month, "print", 99, 1, "10.0000")
    job(first, "print", 99, 1, "10.0000", user_id=None)
    data = client.get("/api/ingest/windows/policy").json()
    assert set(data) == {"schema_version", "generated_at", "users", "printers", "rules", "usage"}
    assert data["schema_version"] == 1 and data["generated_at"].endswith("Z")
    assert data["users"] == [
        {"id": user.id, "username": None, "email": user.email, "department_id": department.id},
        {"id": other.id, "username": "bob", "email": other.email, "department_id": None},
    ]
    assert data["printers"] == [{"name": "P", "cost_per_page_bw": "0.1250", "cost_per_page_color": "0.5000"}]
    assert data["rules"] == [
        {"id": rule.id, "scope": "department", "user_id": None, "department_id": department.id,
         "period": "daily", "page_limit": 7, "cost_limit": "0.0000",
         "active_from": rule.active_from.isoformat(), "active_until": None},
        {"id": user_rule.id, "scope": "user", "user_id": user.id, "department_id": None,
         "period": "monthly", "page_limit": 0, "cost_limit": "2.0000",
         "active_from": now.date().isoformat(), "active_until": now.date().isoformat()},
    ]
    assert len(data["usage"]) == 1
    assert data["usage"][0]["user_id"] == user.id and data["usage"][0]["date"] == first.date().isoformat()
    assert data["usage"][0]["pages"] == 12 and Decimal(data["usage"][0]["cost"]) == Decimal("1.75")


@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_snapshot_includes_acknowledged_jobs_and_large_page_products(client, payload):
    user = User.objects.create_user(email="alice@example.com", username="alice")
    Printer.objects.create(name="P")
    payload.update(pages=50000, copies=50000)
    with patch("apps.jobs.services.pipeline.QuotaCheckStep.handle"):
        assert client.post("/api/ingest/windows/jobs", payload, format="json").status_code == 201
    usage = client.get("/api/ingest/windows/policy").json()["usage"]
    assert len(usage) == 1
    assert usage[0]["user_id"] == user.id
    assert usage[0]["date"] == datetime.fromisoformat(payload["submitted_at"]).date().isoformat()
    assert usage[0]["pages"] == 2_500_000_000
    assert Decimal(usage[0]["cost"]) == 0
    service = QuotaService(DjangoQuotaRuleRepository(), DjangoQuotaUsageRepository(), DjangoJobsAggregator())
    assert service.compute_usage(user.id).pages_used == 2_500_000_000


@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_ambiguous_username_is_logged_unmatched(client, payload):
    User.objects.create_user(email="one@example.com", username="alice")
    User.objects.create_user(email="two@example.com", username="ALICE")
    Printer.objects.create(name="P")
    with patch("apps.jobs.services.pipeline.QuotaCheckStep.handle"):
        response = client.post("/api/ingest/windows/jobs", payload, format="json")
    assert response.status_code == 201
    job = PrintJob.objects.get()
    assert job.user_id is None and "unmatched_user" in job.flags
    assert client.get("/api/ingest/windows/policy").json()["usage"] == []


@override_settings(INGEST_SERVICE_TOKEN="secret")
def test_username_and_another_users_email_are_ambiguous(client, payload):
    User.objects.create_user(email="one@example.com", username="alice@example.com")
    User.objects.create_user(email="alice@example.com", username="other")
    Printer.objects.create(name="P")
    with patch("apps.jobs.services.pipeline.QuotaCheckStep.handle"):
        response = client.post("/api/ingest/windows/jobs",
                               {**payload, "username": "alice@example.com"}, format="json")
    assert response.status_code == 201
    job = PrintJob.objects.get()
    assert job.user_id is None and "unmatched_user" in job.flags


def test_user_list_includes_users_without_jobs_and_requires_operator():
    operator = User.objects.create_user(email="operator@example.com", role="operator")
    other = User.objects.create_user(email="new@example.com", username="new")
    client = APIClient()
    client.force_authenticate(user=operator)
    response = client.get("/api/users")
    assert response.status_code == 200
    assert {"id": other.id, "email": other.email, "username": "new"} in response.json()["results"]
    service = User.objects.create_user(email="service@example.com", role="service")
    client.force_authenticate(user=service)
    assert client.get("/api/users").status_code == 403


def test_rule_validation_and_scoped_daily_computation():
    dept = Department.objects.create(name="D")
    user = User.objects.create_user(email="a@example.com", department=dept)
    day = datetime.now(UTC)
    base = {"scope": "department", "department": dept.id, "period": "daily",
            "page_limit": 3, "cost_limit": "0", "active_from": day.date().isoformat()}
    serializer = QuotaRuleSerializer(data=base)
    assert serializer.is_valid(), serializer.errors
    rule = serializer.save()
    for changes in ({"user": user.id}, {"department": None}, {"period": "yearly"},
                    {"active_until": (day.date() - timedelta(days=1)).isoformat()},
                    {"cost_limit": "-1"}):
        serializer = QuotaRuleSerializer(instance=rule, data=changes, partial=True)
        assert not serializer.is_valid()
    PrintJob.objects.create(uuid=uuid4(), source="windows", job_type="print", user=user,
                            username="a", submitted_at=day, pages=2, copies=2, cost=0)
    service = QuotaService(DjangoQuotaRuleRepository(), DjangoQuotaUsageRepository(), DjangoJobsAggregator())
    assert service.evaluate_for_job(user.id, day)
    rule.page_limit = 0
    rule.save()
    assert not service.evaluate_for_job(user.id, day)
    rule.active_from = day.date() + timedelta(days=1)
    rule.page_limit = 1
    rule.save()
    assert not service.evaluate_for_job(user.id, day)
