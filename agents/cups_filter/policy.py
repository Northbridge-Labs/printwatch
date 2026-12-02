"""Validate policy snapshots and evaluate per-user quotas."""
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation


def _integer(value, minimum=0):
    if type(value) is not int or value < minimum:
        raise ValueError("invalid policy integer")
    return value


def _money(value):
    if not isinstance(value, str | int) or isinstance(value, bool):
        raise ValueError("invalid policy amount")
    try:
        amount = Decimal(value)
    except InvalidOperation as exc:
        raise ValueError("invalid policy amount") from exc
    if not amount.is_finite() or amount < 0:
        raise ValueError("invalid policy amount")
    return amount


def _date(value):
    if not isinstance(value, str):
        raise ValueError("invalid policy date")
    return date.fromisoformat(value)


def _timestamp(value):
    if not isinstance(value, str):
        raise ValueError("invalid timestamp")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timestamp requires an offset")
    return parsed.astimezone(timezone.utc)


def validate_policy(policy):
    if not isinstance(policy, dict) or type(policy.get("schema_version")) is not int or policy["schema_version"] != 1:
        raise ValueError("unsupported policy")
    _timestamp(policy["generated_at"])
    users, printers, rules, usage = (policy[key] for key in ("users", "printers", "rules", "usage"))
    if not all(isinstance(items, list) for items in (users, printers, rules, usage)):
        raise ValueError("invalid policy lists")
    ids = set()
    for user in users:
        identifier = _integer(user["id"], 1)
        if identifier in ids or not isinstance(user["email"], str) or not user["email"]:
            raise ValueError("invalid policy user")
        if user["username"] is not None and not isinstance(user["username"], str):
            raise ValueError("invalid username")
        if user["department_id"] is not None:
            _integer(user["department_id"], 1)
        ids.add(identifier)
    for printer in printers:
        if not isinstance(printer["name"], str) or not printer["name"].strip():
            raise ValueError("invalid printer")
        _money(printer["cost_per_page_bw"])
        _money(printer["cost_per_page_color"])
    rule_ids = set()
    for rule in rules:
        identifier = _integer(rule["id"], 1)
        if identifier in rule_ids or rule["period"] not in ("daily", "monthly"):
            raise ValueError("invalid rule")
        rule_ids.add(identifier)
        if rule["scope"] == "user":
            if type(rule["user_id"]) is not int or rule["user_id"] not in ids or rule["department_id"] is not None:
                raise ValueError("invalid rule target")
        elif rule["scope"] == "department":
            if rule["user_id"] is not None:
                raise ValueError("invalid rule target")
            _integer(rule["department_id"], 1)
        else:
            raise ValueError("invalid rule scope")
        _integer(rule["page_limit"])
        _money(rule["cost_limit"])
        start = _date(rule["active_from"])
        if rule["active_until"] is not None and _date(rule["active_until"]) < start:
            raise ValueError("invalid rule dates")
    for item in usage:
        if type(item["user_id"]) is not int or item["user_id"] not in ids:
            raise ValueError("invalid usage user")
        _date(item["date"])
        _integer(item["pages"])
        _money(item["cost"])
    return policy


def validate_job(job):
    if not isinstance(job, dict) or job.get("source") != "cups":
        raise ValueError("invalid source")
    for key, limit in (("printer", 128), ("username", 150), ("document_name", 255)):
        value = job[key]
        if not isinstance(value, str) or len(value) > limit or (key != "document_name" and not value.strip()):
            raise ValueError(f"invalid {key}")
    _integer(job["pages"])
    _integer(job["copies"], 1)
    if job["pages"] > 2147483647 or job["copies"] > 2147483647:
        raise ValueError("job count exceeds backend limits")
    if type(job["color"]) is not bool or type(job["duplex"]) is not bool:
        raise ValueError("invalid job options")
    _timestamp(job["submitted_at"])
    if not isinstance(job.get("raw", {}), dict):
        raise ValueError("invalid raw metadata")


def evaluate(policy, job, pending):
    """Return allowed, reason, matched user ID and the cached job cost."""
    validate_job(job)
    name = job["username"].casefold()
    users = [u for u in policy["users"] if
             (u["username"] is not None and u["username"].casefold() == name)
             or u["email"].casefold() == name]
    printers = [p for p in policy["printers"] if p["name"] == job["printer"]]
    user = users[0] if len(users) == 1 else None
    printer = printers[0] if len(printers) == 1 else None
    pages = job["pages"] * job["copies"]
    cost = pages * _money(printer["cost_per_page_color" if job["color"] else "cost_per_page_bw"]) if printer else None
    if user is None:
        return True, "Allowed: user is unknown or ambiguous", None, cost
    if not pages:
        return True, "Allowed: page count is unknown", user["id"], cost
    day = _timestamp(job["submitted_at"]).date()
    for rule in policy["rules"]:
        if rule["scope"] == "user":
            applicable = rule["user_id"] == user["id"]
        else:
            applicable = rule["department_id"] == user["department_id"]
        if not applicable or day < _date(rule["active_from"]) or (
            rule["active_until"] is not None and day > _date(rule["active_until"])
        ):
            continue
        start = day if rule["period"] == "daily" else day.replace(day=1)
        used_pages = 0
        used_cost = Decimal(0)
        for item in policy["usage"]:
            if item["user_id"] == user["id"] and start <= _date(item["date"]) <= day:
                used_pages += item["pages"]
                used_cost += _money(item["cost"])
        for entry in pending:
            previous = entry["job"]
            if entry["user_id"] != user["id"] or not start <= _timestamp(previous["submitted_at"]).date() <= day:
                continue
            used_pages += previous["pages"] * previous["copies"]
            if entry["cost"] is not None:
                used_cost += _money(entry["cost"])
        if (rule["page_limit"] and used_pages + pages > rule["page_limit"]) or (
            _money(rule["cost_limit"]) and cost is not None
            and used_cost + cost > _money(rule["cost_limit"])
        ):
            return False, "Quota exceeded", user["id"], cost
    reason = "Allowed" if printer else "Allowed: printer is unknown or ambiguous"
    return True, reason, user["id"], cost
