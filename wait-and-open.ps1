param(
  [string]$Url = "http://127.0.0.1:8788/",
  [int]$TimeoutSeconds = 120
)

# Started by start-codingdance.cmd after the preview server has been launched.
# Do not open the browser until the site really answers; startup can take more than four seconds.
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while ((Get-Date) -lt $deadline) {
  try {
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
    if ($response.StatusCode -eq 200) {
      Start-Process $Url
      exit 0
    }
  } catch {
    # The server is still starting.
  }
  Start-Sleep -Milliseconds 800
}
exit 1
