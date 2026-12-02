using System.Text.Json;
using Microsoft.Data.Sqlite;
using PrintWatch.Agent;

static void Require(bool value, string message)
{
    if (!value) throw new Exception(message);
}

string root = Path.Combine(Path.GetTempPath(), "printwatch-tests-" + Guid.NewGuid());
Directory.CreateDirectory(root);
try
{
    var store = new AgentStore(root, false);
    var day = DateOnly.FromDateTime(DateTime.UtcNow);
    var job = new Job { Source = "windows", Printer = "Office", Username = "alice",
        DocumentName = "document", Pages = 2, Copies = 2, Color = false, Duplex = false,
        SubmittedAt = DateTimeOffset.UtcNow };
    Require(!store.Authorize(job).Allowed, "no cached policy must deny");
    var policy = new Policy
    {
        SchemaVersion = 1, GeneratedAt = DateTimeOffset.UtcNow,
        Users = [new(1, "alice", "alice@example.test", 7)],
        Printers = [new("Office", 0.25m, 1m)],
        Rules = [new(1, "department", null, 7, "daily", 5, 0m, day, null)],
        Usage = []
    };
    string migrationRoot = Path.Combine(root, "migration");
    Directory.CreateDirectory(migrationRoot);
    string legacyPath = Path.Combine(migrationRoot, "agent-state.json");
    var reservedId = Guid.NewGuid();
    var completedId = Guid.NewGuid();
    var legacy = new State
    {
        Policy = policy,
        Jobs =
        [
            new(job with { EventId = reservedId }, "reserved", 1, 1m),
            new(job with { EventId = completedId, Pages = 1, Copies = 1 }, "success", 1, 0.25m)
        ]
    };
    File.WriteAllText(legacyPath, JsonSerializer.Serialize(legacy, Json.Options));
    var migrated = new AgentStore(migrationRoot, false);
    Require(File.Exists(legacyPath), "migration retains the original state file");
    Require(!migrated.Authorize(job).Allowed, "migrated reservations enforce offline quota");
    Require(migrated.Pending().Single().EventId == completedId, "migration retains pending jobs");
    migrated = new AgentStore(migrationRoot, false);
    Require(!migrated.Authorize(job).Allowed && migrated.Pending().Single().EventId == completedId,
        "migrated policy and jobs survive restart");
    migrated.Complete(new(reservedId, false));
    migrated.ApplySync(policy, new HashSet<Guid> { completedId });
    migrated = new AgentStore(migrationRoot, false);
    Require(migrated.Pending().Count == 0 && migrated.Authorize(job).Allowed,
        "restart must not reimport the stale legacy file");

    string invalidRoot = Path.Combine(root, "invalid-migration");
    Directory.CreateDirectory(invalidRoot);
    string invalidLegacy = Path.Combine(invalidRoot, "agent-state.json");
    File.WriteAllText(invalidLegacy, "invalid");
    try { _ = new AgentStore(invalidRoot, false); throw new Exception("invalid legacy state accepted"); }
    catch (JsonException) { }
    File.WriteAllText(invalidLegacy, JsonSerializer.Serialize(legacy, Json.Options));
    var retried = new AgentStore(invalidRoot, false);
    Require(retried.Pending().Single().EventId == completedId, "failed migration can be retried");

    string concurrencyRoot = Path.Combine(root, "concurrency");
    var concurrent = new AgentStore(concurrencyRoot, false);
    concurrent.ApplySync(policy, new HashSet<Guid>());
    var decisions = await Task.WhenAll(Enumerable.Range(0, 10)
        .Select(_ => Task.Run(() => concurrent.Authorize(job))));
    Require(decisions.Count(x => x.Allowed) == 1, "concurrent reservations must not overspend quota");

    string rollbackRoot = Path.Combine(root, "rollback");
    var rollbackStore = new AgentStore(rollbackRoot, false);
    rollbackStore.ApplySync(policy, new HashSet<Guid>());
    var rollbackJob = rollbackStore.Authorize(job);
    rollbackStore.Complete(new(rollbackJob.Id!.Value, true));
    using (var connection = new SqliteConnection(
        new SqliteConnectionStringBuilder { DataSource = Path.Combine(rollbackRoot, "agent.sqlite3"),
            Pooling = false }.ToString()))
    {
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "CREATE TRIGGER reject_delete BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT, 'test failure'); END";
        command.ExecuteNonQuery();
    }
    try
    {
        rollbackStore.ApplySync(policy with { Rules = [] }, new HashSet<Guid> { rollbackJob.Id.Value });
        throw new Exception("database failure ignored");
    }
    catch (SqliteException) { }
    Require(!rollbackStore.Authorize(job).Allowed, "storage failure must deny further jobs");
    rollbackStore = new AgentStore(rollbackRoot, false);
    Require(rollbackStore.Pending().Single().EventId == rollbackJob.Id &&
        !rollbackStore.Authorize(job).Allowed, "failed sync must roll back policy and queued jobs");

    store.ApplySync(policy, new HashSet<Guid>());
    var first = store.Authorize(job);
    Require(first.Allowed && first.Id is not null, "allow under department limit");
    Require(!store.Authorize(job).Allowed, "reserved pages and copies count toward limit");
    store.Complete(new(first.Id!.Value, false));
    var second = store.Authorize(job);
    Require(second.Allowed, "failed printing releases reservation");
    store.Complete(new(second.Id!.Value, true));

    store = new AgentStore(root, false);
    Require(!store.Authorize(job).Allowed, "policy and offline usage survive restart");
    var included = policy with { Usage = [new(1, day, 4, 1m)] };
    store.ApplySync(included, new HashSet<Guid> { second.Id!.Value });
    Require(!store.Authorize(job).Allowed, "synchronized usage still enforced");
    var onePage = job with { Pages = 1, Copies = 1 };
    Require(store.Authorize(onePage).Allowed, "exact quota limit is allowed");
    Require(store.Authorize(job with { Pages = 0 }).Allowed, "unknown page count allowed");
    Require(store.Authorize(job with { Username = "unknown" }).Allowed, "unknown user allowed");
    Require(!store.Authorize(job with { Printer = "unknown" }).Allowed,
        "unknown printer does not bypass a known page limit");
    Require(store.Authorize(job with { Printer = "unknown", Pages = 1, Copies = 1 }).Allowed == false,
        "existing reservations still count for unknown printers");

    try
    {
        store.ApplySync(policy with { SchemaVersion = 99 }, new HashSet<Guid>());
        throw new Exception("invalid policy accepted");
    }
    catch (InvalidDataException) { }
    Require(!store.Authorize(job).Allowed, "invalid refresh retains last valid policy");
    try
    {
        store.ApplySync(policy with { GeneratedAt = policy.GeneratedAt.AddDays(-1) }, new HashSet<Guid>());
        throw new Exception("older policy accepted");
    }
    catch (InvalidDataException) { }
    try
    {
        JsonSerializer.Deserialize<PolicyPrinter>("""{"name":"Office","cost_per_page_bw":"0.1"}""", Json.Options);
        throw new Exception("incomplete policy accepted");
    }
    catch (JsonException) { }
    var wirePolicy = JsonSerializer.Deserialize<Policy>(
        """
        {"schema_version":1,"generated_at":"2026-07-27T12:00:00Z",
         "users":[{"id":1,"username":null,"email":"a@example.test","department_id":1}],
         "printers":[{"name":"P","cost_per_page_bw":"0.1000","cost_per_page_color":"0.5000"}],
         "rules":[{"id":1,"scope":"department","user_id":null,"department_id":1,
         "period":"daily","page_limit":100,"cost_limit":"0.0000","active_from":"2026-07-01","active_until":null}],
         "usage":[{"user_id":1,"date":"2026-07-27","pages":6,"cost":"0.6000"}]}
        """, Json.Options);
    Require(wirePolicy is not null, "backend policy format must deserialize");
    wirePolicy!.Validate();

    string costRoot = Path.Combine(root, "cost");
    var costStore = new AgentStore(costRoot, false);
    costStore.ApplySync(policy with {
        Rules = [new(2, "user", 1, null, "monthly", 0, 1m, day, day)],
        Usage = []
    }, new HashSet<Guid>());
    var atCostLimit = costStore.Authorize(job);
    Require(atCostLimit.Allowed, "cost exactly at limit is allowed");
    Require(!costStore.Authorize(job with { Pages = 1, Copies = 1 }).Allowed,
        "reserved cost counts toward monthly cost limit");
    costStore.ApplySync(policy with {
        GeneratedAt = policy.GeneratedAt.AddSeconds(1),
        Printers = [new("Office", 0.01m, 1m)],
        Rules = [new(2, "user", 1, null, "monthly", 0, 1m, day, day)],
        Usage = []
    }, new HashSet<Guid>());
    Require(!costStore.Authorize(job with { Pages = 1, Copies = 1 }).Allowed,
        "refresh does not reprice outstanding reservations");
    Require(costStore.Authorize(job with { Printer = "unknown" }).Allowed,
        "unknown printer is allowed when cost cannot be calculated");
    Require(costStore.Authorize(job with { Printer = "office" }).Allowed,
        "printer names use the backend's exact matching");

    string syncRoot = Path.Combine(root, "sync");
    var syncStore = new AgentStore(syncRoot, false);
    syncStore.ApplySync(policy, new HashSet<Guid>());
    var syncJob = syncStore.Authorize(job);
    File.WriteAllText(Path.Combine(syncStore.CompletionDirectory, syncJob.Id + ".json"),
        JsonSerializer.Serialize(new Completion(syncJob.Id!.Value, true), Json.Options));
    var handler = new FakeHttpHandler(JsonSerializer.Serialize(included, Json.Options));
    using var http = new HttpClient(handler) { BaseAddress = new Uri("http://localhost/") };
    var sync = new AgentSync(syncStore);
    for (int attempt = 0; attempt < 2; attempt++)
    {
        try { await sync.RunOnce(http, CancellationToken.None); throw new Exception("HTTP failure ignored"); }
        catch (HttpRequestException) { }
        Require(syncStore.Pending().Count == 1, "failed sync must retain completed job");
        Require(!syncStore.Authorize(job).Allowed, "cached policy must enforce while API unavailable");
    }
    await sync.RunOnce(http, CancellationToken.None);
    Require(handler.Ids.Count == 3 && handler.Ids.All(x => x == syncJob.Id),
        "retries must use the same event ID");
    Require(syncStore.Pending().Count == 0 && !syncStore.Authorize(job).Allowed,
        "acknowledged job is reconciled with snapshot without double counting");
    Require(syncStore.Authorize(onePage).Allowed, "synced usage must not be double counted");
    Console.WriteLine("Agent policy tests passed");
}
finally
{
    Directory.Delete(root, true);
}

internal sealed class FakeHttpHandler(string snapshot) : HttpMessageHandler
{
    public List<Guid> Ids { get; } = [];
    private int posts;

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        if (request.Method == HttpMethod.Post)
        {
            string content = await request.Content!.ReadAsStringAsync(token);
            Ids.Add(JsonSerializer.Deserialize<Job>(content, Json.Options)!.EventId);
            posts++;
            return new(posts == 1 ? System.Net.HttpStatusCode.ServiceUnavailable : System.Net.HttpStatusCode.OK);
        }
        return posts == 2
            ? new(System.Net.HttpStatusCode.ServiceUnavailable)
            : new(System.Net.HttpStatusCode.OK) { Content = new StringContent(snapshot) };
    }
}
