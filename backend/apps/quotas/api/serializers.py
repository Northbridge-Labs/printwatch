"""Quotas serializers."""
from decimal import Decimal

from apps.quotas.infrastructure.models import QuotaRule, QuotaUsage
from rest_framework import serializers
from django.utils.translation import gettext as _


class QuotaRuleSerializer(serializers.ModelSerializer):
    cost_limit = serializers.DecimalField(max_digits=12, decimal_places=4, min_value=Decimal("0"), required=False)

    class Meta:
        model = QuotaRule
        fields = [
            "id", "scope", "user", "department", "period",
            "page_limit", "cost_limit", "active_from", "active_until",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate(self, attrs):
        def value(name):
            return attrs.get(name, getattr(self.instance, name, None))

        scope, user, department = value("scope"), value("user"), value("department")
        if scope == "user" and (user is None or department is not None):
            raise serializers.ValidationError(_("User rules require only a user target."))
        if scope == "department" and (department is None or user is not None):
            raise serializers.ValidationError(_("Department rules require only a department target."))
        start, end = value("active_from"), value("active_until")
        if start and end and end < start:
            raise serializers.ValidationError({"active_until": _("Must not precede active_from.")})
        return attrs


class QuotaUsageSerializer(serializers.ModelSerializer):
    class Meta:
        model = QuotaUsage
        fields = [
            "id", "user", "period_start", "period_end",
            "pages_used", "cost_used", "updated_at",
        ]
        read_only_fields = fields
