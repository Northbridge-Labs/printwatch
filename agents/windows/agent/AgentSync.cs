using System.Net.Http.Json;
using System.Text.Json;

namespace PrintWatch.Agent;

internal sealed class AgentSync(AgentStore store)
{
    public async Task RunOnce(HttpClient http, CancellationToken token)
    {
        ProcessCompletions();
        var delivered = new HashSet<Guid>();
        foreach (var job in store.Pending())
        {
            using var response = await http.PostAsJsonAsync("api/ingest/windows/jobs", job, Json.Options, token);
            response.EnsureSuccessStatusCode();
            delivered.Add(job.EventId);
        }
        using var policyResponse = await http.GetAsync("api/ingest/windows/policy", token);
        policyResponse.EnsureSuccessStatusCode();
        var policy = await policyResponse.Content.ReadFromJsonAsync<Policy>(Json.Options, token)
            ?? throw new InvalidDataException("Empty policy response");
        store.ApplySync(policy, delivered);
    }

    private void ProcessCompletions()
    {
        foreach (string path in Directory.EnumerateFiles(store.CompletionDirectory, "*.json"))
        {
            var completion = JsonSerializer.Deserialize<Completion>(File.ReadAllText(path), Json.Options)
                ?? throw new InvalidDataException($"Empty completion file: {path}");
            store.Complete(completion);
            File.Delete(path);
        }
    }
}
