using System.Net.Http.Json;
using System.Text;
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
            // Serialize with a buffered StringContent so the request carries a
            // explicit Content-Length. PostAsJsonAsync uses chunked transfer
            // encoding, which some reverse proxies (e.g. the Vite dev proxy used
            // in local development) fail to forward correctly, leaving the
            // backend with an empty body.
            var body = JsonSerializer.Serialize(job, Json.Options);
            using var content = new StringContent(body, Encoding.UTF8, "application/json");
            using var response = await http.PostAsync("api/ingest/windows/jobs", content, token);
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
