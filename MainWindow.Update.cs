using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.Json;

namespace CloudCorePdfStudio;

public partial class MainWindow
{
    private bool _checkingForUpdates;

    private async Task CheckForUpdatesAsync()
    {
        if (_checkingForUpdates)
        {
            return;
        }

        _checkingForUpdates = true;
        try
        {
            Version latest = await UpdateChecker.GetLatestVersionAsync();
            bool available = latest > UpdateChecker.InstalledVersion;
            PostMessage(new
            {
                type = "updateCheckResult",
                status = available ? "available" : "current",
                currentVersion = UpdateChecker.InstalledVersion.ToString(),
                latestVersion = latest.ToString(),
                releaseUrl = available ? UpdateChecker.ReleasePage(latest) : null
            });
        }
        catch (HttpRequestException ex)
        {
            string error = ex.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests
                ? ex.Message
                : "Could not reach the GitHub release service. Check your connection and try again.";
            ReportUpdateError(error);
        }
        catch (OperationCanceledException)
        {
            ReportUpdateError("The update check timed out. Try again.");
        }
        catch (Exception ex) when (ex is InvalidDataException or JsonException)
        {
            ReportUpdateError("GitHub did not return a valid stable release. Try again later.");
        }
        finally
        {
            _checkingForUpdates = false;
        }
    }

    private void ReportUpdateError(string error)
    {
        PostMessage(new
        {
            type = "updateCheckResult",
            status = "error",
            currentVersion = UpdateChecker.InstalledVersion.ToString(),
            error
        });
    }
}
