using System.Text.Json;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Data.Sqlite;

namespace PrintWatch.Agent;

internal sealed class AgentStore
{
    private readonly object gate = new();
    private readonly string databasePath;
    private State state;
    private bool healthy = true;

    public AgentStore() : this(Path.Combine(Environment.GetFolderPath(
        Environment.SpecialFolder.CommonApplicationData), "PrintWatch"), true)
    {
    }

    internal AgentStore(string root, bool secure)
    {
        Directory.CreateDirectory(root);
        if (secure) SecureDirectory(root);
        CompletionDirectory = Path.Combine(root, "completed");
        Directory.CreateDirectory(CompletionDirectory);
        if (secure) SecureDirectory(CompletionDirectory);
        databasePath = Path.Combine(root, "agent.sqlite3");
        state = Initialize(Path.Combine(root, "agent-state.json"));
    }

    private static void ValidateState(State value)
    {
        value.Policy?.Validate();
        if (value.Jobs is null || value.Jobs.Any(x => x is null || x.Job is null ||
            x.Job.EventId == Guid.Empty || x.Job.Source != "windows" ||
            string.IsNullOrWhiteSpace(x.Job.Username) || string.IsNullOrWhiteSpace(x.Job.Printer) ||
            x.Job.DocumentName is null || x.Job.Pages < 0 || x.Job.Copies < 1 ||
            x.Job.SubmittedAt == default || x.Status is not ("reserved" or "success" or "failed" or "synced")) ||
            value.Jobs.Select(x => x.Job.EventId).Distinct().Count() != value.Jobs.Count)
            throw new InvalidDataException("Invalid agent state");
    }

    public string CompletionDirectory { get; }

    private static void SecureDirectory(string path)
    {
        var directory = new DirectoryInfo(path);
        if ((directory.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException($"Directory is a reparse point: {path}");
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        var administrators = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        var security = new DirectorySecurity();
        security.SetOwner(system);
        security.SetAccessRuleProtection(true, false);
        const InheritanceFlags inheritance = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        security.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl,
            inheritance, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(administrators, FileSystemRights.FullControl,
            inheritance, PropagationFlags.None, AccessControlType.Allow));
        directory.SetAccessControl(security);
    }

    private SqliteConnection OpenDatabase(SqliteOpenMode mode = SqliteOpenMode.ReadWrite)
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = databasePath, Mode = mode, Pooling = false
        }.ToString());
        try
        {
            connection.Open();
            using var command = connection.CreateCommand();
            command.CommandText = "PRAGMA synchronous=FULL";
            command.ExecuteNonQuery();
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    private static int Execute(SqliteConnection connection, SqliteTransaction transaction,
        string sql, params (string Name, object Value)[] parameters)
    {
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = sql;
        foreach (var (name, value) in parameters)
            command.Parameters.AddWithValue(name, value);
        return command.ExecuteNonQuery();
    }

    private static void InsertJob(SqliteConnection connection, SqliteTransaction transaction, JobEntry entry)
    {
        Execute(connection, transaction, "INSERT INTO jobs(id, body) VALUES ($id, $body)",
            ("$id", entry.Job.EventId.ToString()),
            ("$body", JsonSerializer.Serialize(entry, Json.Options)));
    }

    private State Initialize(string legacyPath)
    {
        using var connection = OpenDatabase(SqliteOpenMode.ReadWriteCreate);
        using var transaction = connection.BeginTransaction();
        Execute(connection, transaction, """
            CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY CHECK(id=1));
            CREATE TABLE IF NOT EXISTS policy (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, body TEXT NOT NULL);
            """);
        using var marker = connection.CreateCommand();
        marker.Transaction = transaction;
        marker.CommandText = "SELECT COUNT(*) FROM metadata WHERE id=1";
        if (Convert.ToInt64(marker.ExecuteScalar()) == 0)
        {
            var legacy = File.Exists(legacyPath)
                ? JsonSerializer.Deserialize<State>(File.ReadAllText(legacyPath), Json.Options)
                    ?? throw new InvalidDataException("Empty agent state")
                : new State();
            ValidateState(legacy);
            if (legacy.Policy is not null)
                Execute(connection, transaction, "INSERT INTO policy(id, body) VALUES (1, $body)",
                    ("$body", JsonSerializer.Serialize(legacy.Policy, Json.Options)));
            foreach (var entry in legacy.Jobs)
                InsertJob(connection, transaction, entry);
            Execute(connection, transaction, "INSERT INTO metadata(id) VALUES (1)");
        }
        var loaded = new State();
        using (var command = connection.CreateCommand())
        {
            command.Transaction = transaction;
            command.CommandText = "SELECT body FROM policy WHERE id=1";
            if (command.ExecuteScalar() is string body)
                loaded.Policy = JsonSerializer.Deserialize<Policy>(body, Json.Options)
                    ?? throw new InvalidDataException("Empty policy");
            command.CommandText = "SELECT id, body FROM jobs ORDER BY rowid";
            using var reader = command.ExecuteReader();
            while (reader.Read())
            {
                var entry = JsonSerializer.Deserialize<JobEntry>(reader.GetString(1), Json.Options)
                    ?? throw new InvalidDataException("Empty job");
                if (entry.Job is null || entry.Job.EventId.ToString() != reader.GetString(0))
                    throw new InvalidDataException("Invalid job ID");
                loaded.Jobs.Add(entry);
            }
        }
        ValidateState(loaded);
        transaction.Commit();
        return loaded;
    }

    private void Persist(Action<SqliteConnection, SqliteTransaction> change)
    {
        try
        {
            using var connection = OpenDatabase();
            using var transaction = connection.BeginTransaction();
            change(connection, transaction);
            transaction.Commit();
        }
        catch (Exception ex) when (ex is SqliteException or IOException or UnauthorizedAccessException)
        {
            healthy = false;
            throw;
        }
    }

    public Response Authorize(Job job)
    {
        lock (gate)
        {
            if (!healthy || state.Policy is null)
                return new(false, null, "No valid policy is available");
            if (job.Source != "windows" || string.IsNullOrWhiteSpace(job.Printer) ||
                job.Printer.Length > 128 || string.IsNullOrWhiteSpace(job.Username) ||
                job.Username.Length > 150 || job.DocumentName is null || job.DocumentName.Length > 255 ||
                job.Pages < 0 || job.Copies < 1 || job.SubmittedAt == default)
                return new(false, null, "Invalid job metadata");

            var policy = state.Policy;
            var users = policy.Users.Where(x =>
                string.Equals(x.Username, job.Username, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(x.Email, job.Username, StringComparison.OrdinalIgnoreCase)).ToList();
            var printers = policy.Printers.Where(x =>
                string.Equals(x.Name, job.Printer, StringComparison.Ordinal)).ToList();
            string reason = "Allowed";
            if (users.Count != 1)
                reason = "Allowed: user is unknown or ambiguous";
            else if (job.Pages == 0)
                reason = "Allowed: page count is unknown";
            else
            {
                if (printers.Count != 1)
                    reason = "Allowed: printer is unknown or ambiguous";
                if (!WithinLimits(policy, users[0], printers.Count == 1 ? printers[0] : null, job))
                    return new(false, null, "Quota exceeded");
            }

            var id = Guid.NewGuid();
            int? userId = users.Count == 1 ? users[0].Id : null;
            decimal? cost = printers.Count == 1
                ? checked((long)job.Pages * job.Copies *
                    (job.Color ? printers[0].CostPerPageColor : printers[0].CostPerPageBw))
                : null;
            var entry = new JobEntry(job with { EventId = id }, "reserved", userId, cost);
            Persist((connection, transaction) => InsertJob(connection, transaction, entry));
            state.Jobs.Add(entry);
            return new(true, id, reason);
        }
    }

    private bool WithinLimits(Policy policy, PolicyUser user, PolicyPrinter? printer, Job job)
    {
        DateOnly date = DateOnly.FromDateTime(job.SubmittedAt.UtcDateTime);
        long pages = checked((long)job.Pages * job.Copies);
        decimal? cost = printer is null ? null :
            checked(pages * (job.Color ? printer.CostPerPageColor : printer.CostPerPageBw));
        foreach (var rule in policy.Rules.Where(r =>
            r.ActiveFrom <= date && (r.ActiveUntil is null || r.ActiveUntil >= date) &&
            (r.Scope == "user" ? r.UserId == user.Id : r.DepartmentId == user.DepartmentId)))
        {
            DateOnly start = rule.Period == "daily" ? date : new(date.Year, date.Month, 1);
            long usedPages = 0;
            decimal usedCost = 0;
            foreach (var usage in policy.Usage.Where(u => u.UserId == user.Id && u.Date >= start && u.Date <= date))
            {
                usedPages = checked(usedPages + usage.Pages);
                usedCost = checked(usedCost + usage.Cost);
            }
            foreach (var pending in state.Jobs.Where(x => x.Status is "reserved" or "success"))
            {
                var previous = pending.Job;
                DateOnly previousDate = DateOnly.FromDateTime(previous.SubmittedAt.UtcDateTime);
                if (pending.UserId != user.Id ||
                    previousDate < start || previousDate > date) continue;
                long previousPages = checked((long)previous.Pages * previous.Copies);
                usedPages = checked(usedPages + previousPages);
                if (pending.Cost is not null)
                    usedCost = checked(usedCost + pending.Cost.Value);
            }
            if ((rule.PageLimit > 0 && checked(usedPages + pages) > rule.PageLimit) ||
                (rule.CostLimit > 0 && cost is not null && checked(usedCost + cost.Value) > rule.CostLimit))
                return false;
        }
        return true;
    }

    public void Complete(Completion completion)
    {
        lock (gate)
        {
            if (!healthy) throw new IOException("Agent state is unavailable");
            int index = state.Jobs.FindIndex(x => x.Job.EventId == completion.Id);
            if (index < 0) throw new InvalidDataException($"Unknown job {completion.Id}");
            var entry = state.Jobs[index];
            string next = completion.Success ? "success" : "failed";
            if (entry.Status == "reserved")
            {
                var updated = entry with { Status = next };
                Persist((connection, transaction) =>
                {
                    if (Execute(connection, transaction, "UPDATE jobs SET body=$body WHERE id=$id",
                        ("$body", JsonSerializer.Serialize(updated, Json.Options)),
                        ("$id", completion.Id.ToString())) != 1)
                        throw new InvalidDataException("Reservation missing from database");
                });
                state.Jobs[index] = updated;
            }
            else if (entry.Status != next && !(completion.Success && entry.Status == "synced"))
                throw new InvalidDataException($"Conflicting completion for {completion.Id}");
        }
    }

    public List<Job> Pending()
    {
        lock (gate)
        {
            if (!healthy) throw new IOException("Agent state is unavailable");
            return state.Jobs.Where(x => x.Status == "success").Select(x => x.Job).ToList();
        }
    }

    public void ApplySync(Policy policy, IReadOnlySet<Guid> delivered)
    {
        policy.Validate();
        lock (gate)
        {
            if (!healthy) throw new IOException("Agent state is unavailable");
            if (state.Policy is not null && policy.GeneratedAt < state.Policy.GeneratedAt)
                throw new InvalidDataException("Policy snapshot is older than the cached policy");
            var removed = state.Jobs.Where(x => x.Status is "failed" or "synced" ||
                (x.Status == "success" && delivered.Contains(x.Job.EventId))).ToList();
            Persist((connection, transaction) =>
            {
                Execute(connection, transaction, "INSERT OR REPLACE INTO policy(id, body) VALUES (1, $body)",
                    ("$body", JsonSerializer.Serialize(policy, Json.Options)));
                foreach (var entry in removed)
                    if (Execute(connection, transaction, "DELETE FROM jobs WHERE id=$id",
                        ("$id", entry.Job.EventId.ToString())) != 1)
                        throw new InvalidDataException("Job missing from database");
            });
            state.Jobs.RemoveAll(x => x.Status is "failed" or "synced" ||
                (x.Status == "success" && delivered.Contains(x.Job.EventId)));
            state.Policy = policy;
        }
    }
}
