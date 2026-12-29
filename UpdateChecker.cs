using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;

namespace CloudCorePdfStudio;

internal static class UpdateChecker
{
    private const string Repository = "swaponmahmud/cloudcore-pdf-studio";
    private const string LatestReleaseApi = $"https://api.github.com/repos/{Repository}/releases/latest";
    private static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false })
    {
        Timeout = TimeSpan.FromSeconds(12),
        MaxResponseContentBufferSize = 1024 * 1024
    };

    internal static Version InstalledVersion { get; } =
        Version.Parse(typeof(UpdateChecker).Assembly.GetName().Version!.ToString(3));

    internal static async Task<Version> GetLatestVersionAsync()
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, LatestReleaseApi);
        request.Headers.UserAgent.ParseAdd("CloudCorePdfStudio");
        request.Headers.Accept.ParseAdd("application/vnd.github+json");
        request.Headers.Add("X-GitHub-Api-Version", "2022-11-28");
        request.Headers.CacheControl = new CacheControlHeaderValue { NoCache = true };

        using HttpResponseMessage response = await Client.SendAsync(request).ConfigureAwait(false);
        if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests)
        {
            throw new HttpRequestException("GitHub temporarily refused the update check. Try again later.",
                inner: null, response.StatusCode);
        }
        response.EnsureSuccessStatusCode();

        using var release = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false));
        return ReadReleaseVersion(release.RootElement);
    }

    internal static Version ReadReleaseVersion(JsonElement release)
    {
        if (release.ValueKind != JsonValueKind.Object ||
            !release.TryGetProperty("draft", out JsonElement draft) || draft.ValueKind != JsonValueKind.False ||
            !release.TryGetProperty("prerelease", out JsonElement prerelease) || prerelease.ValueKind != JsonValueKind.False ||
            !release.TryGetProperty("tag_name", out JsonElement tagValue) || tagValue.ValueKind != JsonValueKind.String)
        {
            throw new InvalidDataException("GitHub did not return a published stable release.");
        }

        string tag = tagValue.GetString()!;
        if (!tag.StartsWith('v') || !Version.TryParse(tag.AsSpan(1), out Version? version) ||
            version.Build < 0 || version.Revision >= 0 || tag != $"v{version}")
        {
            throw new InvalidDataException("GitHub returned an invalid release version.");
        }

        return version;
    }

    internal static string ReleasePage(Version version) => $"https://github.com/{Repository}/releases/tag/v{version}";
}
