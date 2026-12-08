"""Seed the database with demo data for development.

Creates departments, users, printers, print jobs (spread over the last N
days), quota rules and alert rules. All demo rows are tagged via
``raw_payload={"seed": "demo"}`` (jobs) or a ``demo@printwatch.test`` /
``Demo`` naming convention so re-runs are clean.

Usage:
    python manage.py seed_demo
    python manage.py seed_demo --jobs 800 --days 90 --fresh
"""
from __future__ import annotations

import random
import uuid
from datetime import timedelta
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.accounts.infrastructure.models import User
from apps.alerts.infrastructure.models import AlertRule
from apps.jobs.infrastructure.models import PrintJob
from apps.printers.infrastructure.models import Department, Printer
from apps.quotas.infrastructure.models import QuotaRule

DEMO_TAG = "demo"

DEPARTMENTS = [
    ("Engineering", "Product engineering team"),
    ("Finance", "Finance & accounting"),
    ("Sales", "Sales & marketing"),
    ("Operations", "IT operations"),
]

# (email, display name, role, department index)
USERS = [
    ("admin@printwatch.test", "Admin User", "admin", None),
    ("operator@printwatch.test", "Operator User", "operator", None),
    ("alice@printwatch.test", "Alice Lee", "operator", 0),
    ("bob@printwatch.test", "Bob Garcia", "operator", 1),
    ("carol@printwatch.test", "Carol Silva", "operator", 2),
    ("dan@printwatch.test", "Dan Chen", "operator", 3),
]

# (name, status, bw_cost, color_cost, scan_cost, department index)
PRINTERS = [
    ("HP LaserJet Pro", "online", Decimal("0.05"), Decimal("0.12"), Decimal("0.03"), 0),
    ("Canon imageRUNNER", "online", Decimal("0.04"), Decimal("0.10"), Decimal("0.02"), 1),
    ("Epson WorkForce", "offline", Decimal("0.06"), Decimal("0.14"), Decimal("0.04"), 2),
    ("Brother MFC", "error", Decimal("0.05"), Decimal("0.11"), Decimal("0.03"), 3),
    ("Xerox VersaLink", "online", Decimal("0.07"), Decimal("0.15"), Decimal("0.05"), 0),
]

DOCUMENTS = [
    "Quarterly Report.pdf", "Invoice 1042.pdf", "Meeting Notes.docx",
    "Architecture Diagram.png", "Payroll Sheet.xlsx", "Contract Draft.pdf",
    "Presentation.pptx", "Scan Receipt.jpg", "Form J-12.pdf",
    "Budget Forecast.xlsx", "Onboarding Guide.pdf", "Spec v2.docx",
]

JOB_TYPES = ["print", "scan", "copy"]
SOURCES = ["cups", "windows", "api"]


def _cost(job_type: str, color: bool, pages: int, copies: int, printer: Printer) -> Decimal:
    if printer is None:
        return Decimal(0)
    if job_type == "scan":
        return Decimal(printer.scan_cost_per_page) * Decimal(pages)
    rate = printer.cost_per_page_color if color else printer.cost_per_page_bw
    return Decimal(rate) * Decimal(pages) * Decimal(copies)


class Command(BaseCommand):
    help = "Seed the database with demo data for development."

    def add_arguments(self, parser):
        parser.add_argument("--jobs", type=int, default=400,
                            help="Number of demo print jobs to generate (default 400).")
        parser.add_argument("--days", type=int, default=90,
                            help="Spread jobs over this many past days (default 90).")
        parser.add_argument("--fresh", action="store_true",
                            help="Delete existing demo data before seeding.")

    def handle(self, *args, **options):
        n_jobs = options["jobs"]
        days = options["days"]
        fresh = options["fresh"]
        now = timezone.now()

        # ── Reference data ───────────────────────────────────────────────
        departments = []
        for name, desc in DEPARTMENTS:
            dept, created = Department.objects.get_or_create(
                name=name, defaults={"description": desc},
            )
            departments.append(dept)
            self.stdout.write(f"  dept {'+' if created else '='} {dept.name}")

        users = []
        for email, display, role, dept_idx in USERS:
            user, created = User.objects.get_or_create(
                email=email,
                defaults={
                    "username": display,
                    "role": role,
                    "is_staff": role == "admin",
                    "is_superuser": role == "admin",
                    "department": departments[dept_idx] if dept_idx is not None else None,
                },
            )
            if created:
                user.set_password("printwatch")
                user.save()
            users.append(user)
            self.stdout.write(f"  user {'+' if created else '='} {user.email} ({role})")

        printers = []
        for name, status_, bw, color, scan, dept_idx in PRINTERS:
            printer, created = Printer.objects.get_or_create(
                name=name,
                defaults={
                    "status": status_,
                    "host": f"{name.lower().replace(' ', '-')}.local",
                    "model": name.split()[0],
                    "department": departments[dept_idx],
                    "cost_per_page_bw": bw,
                    "cost_per_page_color": color,
                    "scan_cost_per_page": scan,
                },
            )
            printers.append(printer)
            self.stdout.write(f"  printer {'+' if created else '='} {printer.name} [{status_}]")

        # ── Quota rules ──────────────────────────────────────────────────
        QuotaRule.objects.update_or_create(
            scope="user", user=users[2],  # alice
            defaults={
                "department": None,
                "period": "monthly",
                "page_limit": 500,
                "cost_limit": Decimal("25.00"),
                "active_from": (now - timedelta(days=30)).date(),
                "active_until": None,
            },
        )
        QuotaRule.objects.update_or_create(
            scope="department", department=departments[0],  # Engineering
            defaults={
                "user": None,
                "period": "daily",
                "page_limit": 50,
                "cost_limit": Decimal("5.00"),
                "active_from": (now - timedelta(days=30)).date(),
                "active_until": None,
            },
        )
        self.stdout.write("  quota rules: 1 user (alice) + 1 department (Engineering)")

        # ── Alert rules ──────────────────────────────────────────────────
        AlertRule.objects.update_or_create(
            name="Demo: quota breach",
            defaults={
                "rule_type": "quota_breach",
                "channel": "webhook",
                "target": "https://example.com/webhook",
                "enabled": True,
            },
        )
        AlertRule.objects.update_or_create(
            name="Demo: printer offline",
            defaults={
                "rule_type": "printer_offline",
                "channel": "email",
                "target": "ops@printwatch.test",
                "enabled": True,
            },
        )
        self.stdout.write("  alert rules: quota_breach + printer_offline")

        # ── Print jobs ───────────────────────────────────────────────────
        if fresh:
            deleted, _ = PrintJob.objects.filter(
                raw_payload__contains={"seed": DEMO_TAG}
            ).delete()
            self.stdout.write(f"  removed {deleted} existing demo jobs")

        existing = PrintJob.objects.filter(
            raw_payload__contains={"seed": DEMO_TAG}
        ).count()
        if existing and not fresh:
            self.stdout.write(f"  {existing} demo jobs already present (use --fresh to regenerate)")
            return

        regular_users = [u for u in users if u.role == "operator"]
        bulk = []
        for _ in range(n_jobs):
            job_type = random.choice(JOB_TYPES)
            source = random.choice(SOURCES)
            printer = random.choice(printers)
            user = random.choice(regular_users)
            color = random.random() < 0.3
            pages = random.randint(1, 80)
            copies = random.randint(1, 3) if job_type != "scan" else 1
            age_days = random.randint(0, days - 1)
            seconds = random.randint(0, 86399)
            submitted = now - timedelta(days=age_days, seconds=seconds)
            cost = _cost(job_type, color, pages, copies, printer)
            bulk.append(PrintJob(
                uuid=uuid.uuid4(),
                job_type=job_type,
                source=source,
                user=user,
                username=user.username or user.email,
                printer=printer,
                printer_name=printer.name,
                document_name=random.choice(DOCUMENTS),
                pages=pages,
                copies=copies,
                color=color,
                duplex=random.random() < 0.4,
                submitted_at=submitted,
                cost=cost,
                raw_payload={"seed": DEMO_TAG},
                flags=["quota_breached"] if random.random() < 0.05 else [],
            ))
        PrintJob.objects.bulk_create(bulk)
        self.stdout.write(self.style.SUCCESS(f"  created {n_jobs} demo jobs over {days} days"))

        self.stdout.write(self.style.SUCCESS("Seed complete."))
        self.stdout.write("  Login with admin@printwatch.test / printwatch")
