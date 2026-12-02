using PrintWatch.Agent;

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddWindowsService(options => options.ServiceName = "PrintWatchAgent");
builder.Services.AddSingleton<AgentStore>();
builder.Services.AddHostedService<AgentWorker>();
await builder.Build().RunAsync();
