# Run interactively from a trusted local PowerShell session.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http

$uri = 'https://www.qevanta.in/hooks/whatsapp'
$body = [Text.Encoding]::UTF8.GetBytes('{"object":"whatsapp_business_account","entry":[]}')
$handler = [Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect = $false
$client = [Net.Http.HttpClient]::new($handler)
$request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, $uri)
$hmac = [Security.Cryptography.HMACSHA256]::new()
$secret = Read-Host 'Production Meta app secret (hidden)' -AsSecureString
$key = $null
$response = $null
try {
    if ($secret.Length -eq 0) { throw 'An app secret is required.' }
    $key = [Text.Encoding]::UTF8.GetBytes([PSCredential]::new('Meta', $secret).GetNetworkCredential().Password)
    $hmac.Key = $key
    $signature = [BitConverter]::ToString($hmac.ComputeHash($body)).Replace('-', '').ToLowerInvariant()
    $request.Headers.Add('X-Hub-Signature-256', "sha256=$signature")
    $request.Content = [Net.Http.ByteArrayContent]::new($body)
    $request.Content.Headers.ContentType = [Net.Http.Headers.MediaTypeHeaderValue]::new('application/json')
    $response = $client.SendAsync($request).GetAwaiter().GetResult()
    if ([int]$response.StatusCode -ne 204) { throw "Webhook returned HTTP $([int]$response.StatusCode). Expected 204." }
    'HTTP 204 - signed empty webhook accepted.'
} finally {
    if ($key) { [Array]::Clear($key, 0, $key.Length) }
    $secret.Dispose()
    $hmac.Dispose()
    if ($response) { $response.Dispose() }
    $request.Dispose()
    $client.Dispose()
}
