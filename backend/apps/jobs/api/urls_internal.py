"""Internal ingest routes (under /api/ingest/)."""
from django.urls import path

from .views_internal import CupsJobView, InternalIngestView, WindowsJobView, WindowsPolicyView

urlpatterns = [
    path("jobs", InternalIngestView.as_view(), name="internal-ingest-jobs"),
    path("windows/policy", WindowsPolicyView.as_view(), name="windows-policy"),
    path("windows/jobs", WindowsJobView.as_view(), name="windows-jobs"),
    path("cups/policy", WindowsPolicyView.as_view(), name="cups-policy"),
    path("cups/jobs", CupsJobView.as_view(), name="cups-jobs"),
]
