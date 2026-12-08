"""Internal ingest endpoints used by the native agents.

Tagged ``internal`` so the preprocessing hook hides it from the public
Swagger UI. Uses a service token (header ``X-Ingest-Token``), not JWT.
"""
from dataclasses import replace
from datetime import UTC, datetime
from hmac import compare_digest

from apps.common.container import container
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import BigIntegerField, F, Sum
from django.db.models.functions import Cast, TruncDate
from django.utils.decorators import method_decorator
from django.utils.translation import gettext as _
from drf_spectacular.utils import extend_schema
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle
from rest_framework.views import APIView

from .serializers import (
    CupsJobRequestSerializer,
    JobLogRequestSerializer,
    WindowsJobRequestSerializer,
)


def valid_ingest_token(request):
    token = request.headers.get("X-Ingest-Token", "")
    expected = settings.INGEST_SERVICE_TOKEN
    return bool(token and expected) and compare_digest(
        token.encode("utf-8"), expected.encode("utf-8")
    )


class InvalidIngestTokenThrottle(UserRateThrottle):
    def allow_request(self, request, view):
        return valid_ingest_token(request) or super().allow_request(request, view)


class InternalIngestView(APIView):
    """Receive a job payload from a native agent."""

    permission_classes = [permissions.AllowAny]  # service-token checked below
    throttle_classes = [InvalidIngestTokenThrottle]

    @extend_schema(
        tags=["internal"],
        exclude=True,
        request=JobLogRequestSerializer,
        responses={201: dict},
    )
    def post(self, request):
        if not valid_ingest_token(request):
            return Response({"detail": _("Invalid ingest token")}, status=401)

        serializer = JobLogRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        from apps.jobs.services.processors import IngestionProcessorFactory

        source = request.data.get("source", "cups")
        processor = IngestionProcessorFactory.get(source)
        record = processor.to_job_record({
            "job_type": data["job_type"],
            "printer": data["printer"],
            "username": data["username"],
            "document": data.get("document_name", ""),
            "pages": data["pages"],
            "copies": data["copies"],
            "color": data["color"],
            "duplex": data["duplex"],
            "submitted_at": data["submitted_at"].isoformat(),
            "raw": request.data.get("raw", {}),
        })

        facade = container.resolve("job_ingestion_facade")
        result = facade.ingest(record)
        return Response(
            {
                "id": result.job.id,
                "uuid": result.job.uuid,
                "cost": str(result.job.cost),
                "flags": result.job.flags,
            },
            status=status.HTTP_201_CREATED,
        )


@extend_schema(tags=["internal"], exclude=True)
class WindowsPolicyView(APIView):
    authentication_classes = []
    permission_classes = [permissions.AllowAny]
    throttle_classes = [InvalidIngestTokenThrottle]

    def get(self, request):
        if not valid_ingest_token(request):
            return Response({"detail": _("Invalid ingest token")}, status=401)

        from apps.accounts.infrastructure.models import User
        from apps.jobs.infrastructure.models import PrintJob
        from apps.printers.infrastructure.models import Printer
        from apps.quotas.infrastructure.models import QuotaRule

        now = datetime.now(UTC)
        start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        end = start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)
        usage = (
            PrintJob.objects.filter(
                user__isnull=False, job_type__in=("print", "copy"),
                submitted_at__gte=start, submitted_at__lt=end,
            )
            .order_by()
            .annotate(date=TruncDate("submitted_at", tzinfo=UTC))
            .values("user_id", "date")
            .annotate(pages=Sum(Cast(F("pages"), BigIntegerField()) * F("copies")),
                      cost=Sum("cost"))
            .order_by("user_id", "date")
        )
        response = Response({
            "schema_version": 1,
            "generated_at": now.isoformat().replace("+00:00", "Z"),
            "users": list(User.objects.order_by("id").values(
                "id", "username", "email", "department_id"
            )),
            "printers": [
                {"name": p.name, "cost_per_page_bw": str(p.cost_per_page_bw),
                 "cost_per_page_color": str(p.cost_per_page_color)}
                for p in Printer.objects.order_by("name")
            ],
            "rules": [
                {"id": r.id, "scope": r.scope, "user_id": r.user_id,
                 "department_id": r.department_id, "period": r.period,
                 "page_limit": r.page_limit, "cost_limit": str(r.cost_limit),
                 "active_from": r.active_from.isoformat(),
                 "active_until": r.active_until.isoformat() if r.active_until else None}
                for r in QuotaRule.objects.order_by("id")
            ],
            "usage": [
                {"user_id": row["user_id"], "date": row["date"].isoformat(),
                 "pages": row["pages"], "cost": str(row["cost"])}
                for row in usage
            ],
        })
        response["Cache-Control"] = "no-store"
        return response


@extend_schema(tags=["internal"], exclude=True)
@method_decorator(transaction.non_atomic_requests, name="dispatch")
class WindowsJobView(APIView):
    authentication_classes = []
    permission_classes = [permissions.AllowAny]
    throttle_classes = [InvalidIngestTokenThrottle]
    serializer_class = WindowsJobRequestSerializer
    source = "windows"

    def post(self, request):
        if not valid_ingest_token(request):
            return Response({"detail": _("Invalid ingest token")}, status=401)

        from apps.jobs.infrastructure.models import PrintJob
        from apps.jobs.services.processors import IngestionProcessorFactory

        serializer = self.serializer_class(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        record = IngestionProcessorFactory.get(self.source).to_job_record({
            "job_type": data["job_type"], "printer": data["printer"],
            "username": data["username"], "document": data.get("document_name", ""),
            "pages": data["pages"], "copies": data["copies"],
            "color": data["color"], "duplex": data["duplex"],
            "submitted_at": data["submitted_at"].isoformat(), "raw": data["raw"],
        })
        record = replace(record, event_id=data["event_id"])

        def duplicate_response(job):
            same = (
                job.source == record.source and job.job_type == record.job_type
                and job.printer_name == record.printer_name and job.username == record.username
                and job.document_name == record.document_name and job.pages == record.pages
                and job.copies == record.copies and job.color == record.color
                and job.duplex == record.duplex and job.submitted_at == record.submitted_at
                and job.raw_payload == record.raw_payload
            )
            if not same:
                return Response({"detail": _("Event ID already used for a different job")}, status=409)
            return Response({"id": job.id, "uuid": job.uuid, "cost": str(job.cost),
                             "flags": job.flags}, status=200)

        existing = PrintJob.objects.filter(uuid=record.event_id).first()
        if existing:
            return duplicate_response(existing)
        try:
            with transaction.atomic(durable=True):
                result = container.resolve("job_ingestion_facade").ingest(record)
        except IntegrityError:
            existing = PrintJob.objects.filter(uuid=record.event_id).first()
            if existing is None:
                raise
            return duplicate_response(existing)
        return Response({"id": result.job.id, "uuid": result.job.uuid,
                         "cost": str(result.job.cost), "flags": result.job.flags},
                        status=status.HTTP_201_CREATED)


class CupsJobView(WindowsJobView):
    serializer_class = CupsJobRequestSerializer
    source = "cups"
