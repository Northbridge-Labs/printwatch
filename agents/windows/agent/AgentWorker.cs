using System.IO.Pipes;
using System.Text;
using System.Text.Json;

namespace PrintWatch.Agent;

internal sealed class AgentWorker(AgentStore store, ILogger<AgentWorker> logger) : BackgroundService
{
    private const string PipeName = "PrintWatchAgent";
    private readonly AgentConfig config = LoadConfig();

    private static AgentConfig LoadConfig()
    {
        string path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
            "PrintWatch", "agent.json");
        var value = JsonSerializer.Deserialize<AgentConfig>(File.ReadAllText(path), Json.Options)
            ?? throw new InvalidDataException("Empty agent configuration");
        value.Validate();
        return value;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        { BaseAddress = new Uri(config.ApiBaseUrl.TrimEnd('/') + "/"),
            Timeout = TimeSpan.FromSeconds(15) };
        http.DefaultRequestHeaders.Add("X-Ingest-Token", config.IngestToken);
        await Task.WhenAll(Serve(stoppingToken), Synchronize(http, stoppingToken));
    }

    private async Task Serve(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            var pipe = new NamedPipeServerStream(PipeName, PipeDirection.InOut,
                NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            try { await pipe.WaitForConnectionAsync(token); }
            catch { await pipe.DisposeAsync(); throw; }
            _ = Handle(pipe, token);
        }
    }

    private async Task Handle(NamedPipeServerStream pipe, CancellationToken token)
    {
        await using (pipe)
        {
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
                timeout.CancelAfter(TimeSpan.FromSeconds(5));
                using var reader = new StreamReader(pipe, new UTF8Encoding(false, true), false, 4096, true);
                using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, true) { AutoFlush = true };
                string? line = await reader.ReadLineAsync(timeout.Token);
                if (line is null || line.Length > 16384) throw new InvalidDataException("Invalid request length");
                var request = JsonSerializer.Deserialize<Request>(line, Json.Options);
                if (request?.Type != "authorize" || request.Job is null)
                    throw new InvalidDataException("Invalid request");
                var response = store.Authorize(request.Job);
                if (response.Reason != "Allowed") logger.LogWarning("Print authorization: {Reason}", response.Reason);
                await writer.WriteLineAsync(JsonSerializer.Serialize(response, Json.Options).AsMemory(), timeout.Token);
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !token.IsCancellationRequested)
            {
                logger.LogError(ex, "Print authorization failed");
            }
        }
    }

    private async Task Synchronize(HttpClient http, CancellationToken token)
    {
        var sync = new AgentSync(store);
        while (!token.IsCancellationRequested)
        {
            try
            {
                await sync.RunOnce(http, token);
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !token.IsCancellationRequested)
            {
                logger.LogError(ex, "Policy synchronization failed; retaining last valid policy and queued jobs");
            }
            await Task.Delay(TimeSpan.FromSeconds(config.SyncIntervalSeconds), token);
        }
    }

}
