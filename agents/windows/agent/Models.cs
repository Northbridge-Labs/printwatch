using System.Text.Json;
using System.Text.Json.Serialization;

namespace PrintWatch.Agent;

internal static class Json
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        PropertyNameCaseInsensitive = false,
        NumberHandling = JsonNumberHandling.AllowReadingFromString
    };
}

internal sealed record Job
{
    public required string Source { get; init; }
    public required string Printer { get; init; }
    public required string Username { get; init; }
    public required string DocumentName { get; init; }
    public required int Pages { get; init; }
    public required int Copies { get; init; }
    public required bool Color { get; init; }
    public required bool Duplex { get; init; }
    public required DateTimeOffset SubmittedAt { get; init; }
    public Guid EventId { get; init; }
}

internal sealed record PolicyUser([property: JsonRequired] int Id, [property: JsonRequired] string? Username,
    [property: JsonRequired] string Email, [property: JsonRequired] int? DepartmentId);
internal sealed record PolicyPrinter([property: JsonRequired] string Name,
    [property: JsonRequired] decimal CostPerPageBw, [property: JsonRequired] decimal CostPerPageColor);
internal sealed record PolicyRule([property: JsonRequired] int Id, [property: JsonRequired] string Scope,
    [property: JsonRequired] int? UserId, [property: JsonRequired] int? DepartmentId,
    [property: JsonRequired] string Period, [property: JsonRequired] int PageLimit,
    [property: JsonRequired] decimal CostLimit, [property: JsonRequired] DateOnly ActiveFrom,
    [property: JsonRequired] DateOnly? ActiveUntil);
internal sealed record PolicyUsage([property: JsonRequired] int UserId, [property: JsonRequired] DateOnly Date,
    [property: JsonRequired] long Pages, [property: JsonRequired] decimal Cost);

internal sealed record Policy
{
    public required int SchemaVersion { get; init; }
    public required DateTimeOffset GeneratedAt { get; init; }
    public required List<PolicyUser> Users { get; init; }
    public required List<PolicyPrinter> Printers { get; init; }
    public required List<PolicyRule> Rules { get; init; }
    public required List<PolicyUsage> Usage { get; init; }

    public void Validate()
    {
        if (SchemaVersion != 1 || GeneratedAt == default ||
            Users is null || Printers is null || Rules is null || Usage is null ||
            Users.Any(x => x.Id <= 0 || string.IsNullOrEmpty(x.Email)) ||
            Users.Select(x => x.Id).Distinct().Count() != Users.Count ||
            Printers.Any(x => string.IsNullOrWhiteSpace(x.Name) || x.CostPerPageBw < 0 || x.CostPerPageColor < 0))
            throw new InvalidDataException("Invalid policy snapshot");
        var userIds = Users.Select(x => x.Id).ToHashSet();
        if (Rules.Any(x => x.Id <= 0 || x.Scope is not ("user" or "department") ||
                x.Period is not ("daily" or "monthly") || x.PageLimit < 0 || x.CostLimit < 0 ||
                x.ActiveFrom == default || x.ActiveUntil < x.ActiveFrom ||
                (x.Scope == "user"
                    ? x.UserId is null || x.DepartmentId is not null || !userIds.Contains(x.UserId.Value)
                    : x.UserId is not null || x.DepartmentId is null || x.DepartmentId <= 0)) ||
            Rules.Select(x => x.Id).Distinct().Count() != Rules.Count ||
            Usage.Any(x => x.UserId <= 0 || !userIds.Contains(x.UserId) ||
                x.Date == default || x.Pages < 0 || x.Cost < 0))
            throw new InvalidDataException("Invalid policy snapshot");
    }
}

internal sealed record JobEntry([property: JsonRequired] Job Job, [property: JsonRequired] string Status,
    [property: JsonRequired] int? UserId, [property: JsonRequired] decimal? Cost);

internal sealed class State
{
    [JsonRequired]
    public Policy? Policy { get; set; }
    [JsonRequired]
    public List<JobEntry> Jobs { get; set; } = [];
}

internal sealed record Request(string Type, Job? Job);
internal sealed record Response(bool Allowed, Guid? Id, string Reason);
internal sealed record Completion(Guid Id, bool Success);

internal sealed record AgentConfig
{
    public required string ApiBaseUrl { get; init; }
    public required string IngestToken { get; init; }
    public int SyncIntervalSeconds { get; init; } = 30;

    public void Validate()
    {
        if (!Uri.TryCreate(ApiBaseUrl, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && !(uri.Scheme == Uri.UriSchemeHttp && uri.IsLoopback)) ||
            !string.IsNullOrEmpty(uri.UserInfo) || !string.IsNullOrEmpty(uri.Query) ||
            !string.IsNullOrEmpty(uri.Fragment) || string.IsNullOrWhiteSpace(IngestToken) ||
            IngestToken.Any(c => c < 33 || c > 126) ||
            SyncIntervalSeconds < 1)
            throw new InvalidDataException("Invalid agent configuration; HTTPS and an ingest token are required");
    }
}
