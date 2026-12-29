using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace CloudCorePdfStudio;

public partial class MainWindow : Window
{
    private const string AppOrigin = "https://app.cloudcore.local";
    private const string AppEntryUrl = AppOrigin + "/index.html";
    private const string StartupPdfScheme = "cloudcore-pdf";
    private const long MaximumPdfBytes = 512L * 1024L * 1024L;
    private readonly string? _startupPdfArgument;
    private FileStream? _offeredPdfStream;
    private string? _offeredPdfUrl;
    private bool _startupPdfOffered;
    private bool _offeredPdfRequested;
    private bool _coreEventsAttached;
    private bool _initializing;
    private bool _closed;

    public MainWindow(string? startupPdfArgument)
    {
        _startupPdfArgument = startupPdfArgument;
        InitializeComponent();
        Loaded += MainWindow_Loaded;
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        await InitializeEditorAsync();
    }

    private async Task InitializeEditorAsync()
    {
        if (_initializing)
        {
            return;
        }

        _initializing = true;
        RetryButton.IsEnabled = false;
        StartupOverlay.Visibility = Visibility.Visible;
        LoadingPanel.Visibility = Visibility.Visible;
        ErrorPanel.Visibility = Visibility.Collapsed;

        try
        {
            string webRoot = Path.Combine(AppContext.BaseDirectory, "Web");
            string entryPoint = Path.Combine(webRoot, "index.html");
            if (!File.Exists(entryPoint))
            {
                throw new FileNotFoundException(
                    "Editor web files were not found. Build the Web app and make sure Web\\index.html is included.",
                    entryPoint);
            }

            string userDataFolder = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "CloudCoreSoft",
                "CloudCore PDF Studio",
                "WebView2");
            Directory.CreateDirectory(userDataFolder);

            var startupScheme = new CoreWebView2CustomSchemeRegistration(StartupPdfScheme)
            {
                HasAuthorityComponent = true,
                TreatAsSecure = true,
                AllowedOrigins = [AppOrigin]
            };
            var options = new CoreWebView2EnvironmentOptions(customSchemeRegistrations: [startupScheme]);
            CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(
                browserExecutableFolder: null,
                userDataFolder: userDataFolder,
                options: options);
            await EditorWebView.EnsureCoreWebView2Async(environment);

            ConfigureBrowser(webRoot);
            EditorWebView.CoreWebView2.Navigate(AppEntryUrl);
        }
        catch (Exception ex)
        {
            ShowStartupError(GetFriendlyError(ex));
        }
        finally
        {
            _initializing = false;
            RetryButton.IsEnabled = true;
        }
    }

    private void ConfigureBrowser(string webRoot)
    {
        CoreWebView2 core = EditorWebView.CoreWebView2;
        CoreWebView2Settings settings = core.Settings;
        settings.AreDefaultContextMenusEnabled = false;
        settings.AreDevToolsEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.IsZoomControlEnabled = false;
        settings.AreHostObjectsAllowed = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;

        core.SetVirtualHostNameToFolderMapping(
            "app.cloudcore.local",
            webRoot,
            CoreWebView2HostResourceAccessKind.Allow);

        if (_coreEventsAttached)
        {
            return;
        }

        core.WebMessageReceived += Core_WebMessageReceived;
        core.WebResourceRequested += Core_WebResourceRequested;
        core.NewWindowRequested += Core_NewWindowRequested;
        core.NavigationStarting += Core_NavigationStarting;
        core.NavigationCompleted += Core_NavigationCompleted;
        _coreEventsAttached = true;
    }

    private async void Core_WebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!e.Source.Equals(AppEntryUrl, StringComparison.Ordinal))
        {
            return;
        }

        try
        {
            using JsonDocument message = JsonDocument.Parse(e.WebMessageAsJson);
            JsonElement root = message.RootElement;
            if (!root.TryGetProperty("type", out JsonElement typeElement))
            {
                return;
            }

            switch (typeElement.GetString())
            {
                case "ready":
                    StartupOverlay.Visibility = Visibility.Collapsed;
                    OfferStartupPdf();
                    break;
                case "startupPdfConsumed":
                    if (TryGetString(root, "url", out string? consumedUrl) && consumedUrl == _offeredPdfUrl)
                    {
                        CloseOfferedPdf();
                    }
                    break;
                case "openDefaultApps":
                    OpenDefaultAppsSettings();
                    break;
                case "savePdf":
                    await SavePdfAsync(root);
                    break;
                case "printPdf":
                    ShowPdfPrintPreview();
                    break;
                case "pdfPrinterStatus":
                    await ReportPdfPrinterStatusAsync(openPreferences: false);
                    break;
                case "pdfPrinterPreferences":
                    await ReportPdfPrinterStatusAsync(openPreferences: true);
                    break;
                case "pdfPrinterTest":
                    await SavePrinterTestAsync(root);
                    break;
                case "openExternal":
                    if (TryGetString(root, "url", out string? url))
                    {
                        OpenExternalUrl(url);
                    }
                    break;
            }
        }
        catch (Exception ex)
        {
            PostMessage(new
            {
                type = "nativeSaveResult",
                success = false,
                canceled = false,
                error = ex.Message
            });
        }
    }

    private void OfferStartupPdf()
    {
        if (_startupPdfOffered || string.IsNullOrWhiteSpace(_startupPdfArgument))
        {
            return;
        }

        _startupPdfOffered = true;
        OfferPdf(_startupPdfArgument);
    }

    private void OfferPdf(string fileName)
    {
        if (_offeredPdfUrl is not null)
        {
            PostMessage(new { type = "nativeOpenError", error = "Another PDF is still opening. Use Open PDF to try again." });
            return;
        }

        try
        {
            string path = Path.GetFullPath(fileName);
            if (!Path.GetExtension(path).Equals(".pdf", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException("Choose a file with the .pdf extension.");
            }

            _offeredPdfStream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete,
                bufferSize: 64 * 1024, FileOptions.SequentialScan);
            if (_offeredPdfStream.Length > MaximumPdfBytes)
            {
                throw new InvalidDataException("This file is larger than the 512 MB limit for opening from Windows.");
            }

            string url = $"{StartupPdfScheme}://startup/{Guid.NewGuid():N}";
            EditorWebView.CoreWebView2.AddWebResourceRequestedFilter(
                url, CoreWebView2WebResourceContext.Fetch, CoreWebView2WebResourceRequestSourceKinds.Document);
            _offeredPdfUrl = url;
            PostMessage(new { type = "openPdf", name = Path.GetFileName(path), url });
        }
        catch (Exception ex)
        {
            CloseOfferedPdf();
            PostMessage(new { type = "nativeOpenError", error = $"Could not open the PDF. {ex.Message}" });
        }
    }

    private void Core_WebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        if (!e.Request.Uri.Equals(_offeredPdfUrl, StringComparison.Ordinal))
        {
            return;
        }

        CoreWebView2Environment environment = EditorWebView.CoreWebView2.Environment;
        const string corsHeaders = "Access-Control-Allow-Origin: " + AppOrigin + "\r\nCache-Control: no-store";
        if (_offeredPdfRequested || _offeredPdfStream is null || e.Request.Method != "GET" ||
            !e.Request.Headers.Contains("Origin") || e.Request.Headers.GetHeader("Origin") != AppOrigin)
        {
            e.Response = environment.CreateWebResourceResponse(null, 404, "Not Found", corsHeaders);
            return;
        }

        _offeredPdfRequested = true;
        e.Response = environment.CreateWebResourceResponse(_offeredPdfStream, 200, "OK",
            $"{corsHeaders}\r\nContent-Type: application/pdf\r\nContent-Length: {_offeredPdfStream.Length}");
    }

    private void CloseOfferedPdf()
    {
        string? url = _offeredPdfUrl;
        _offeredPdfUrl = null;
        _offeredPdfRequested = false;
        _offeredPdfStream?.Dispose();
        _offeredPdfStream = null;
        if (url is not null)
        {
            EditorWebView.CoreWebView2?.RemoveWebResourceRequestedFilter(
                url, CoreWebView2WebResourceContext.Fetch, CoreWebView2WebResourceRequestSourceKinds.Document);
        }
    }

    protected override void OnClosed(EventArgs e)
    {
        _closed = true;
        _offeredPdfStream?.Dispose();
        base.OnClosed(e);
    }

    private void OpenDefaultAppsSettings()
    {
        if (!WindowsPdfDefaults.TryOpen())
        {
            PostMessage(new { type = "nativeDefaultAppsError", error = WindowsPdfDefaults.ManualSteps });
        }
    }

    private async Task SavePdfAsync(JsonElement message)
    {
        string? encoded = null;
        foreach (string propertyName in new[] { "base64", "bytesBase64", "data", "dataUrl" })
        {
            if (TryGetString(message, propertyName, out string? value) && !string.IsNullOrWhiteSpace(value))
            {
                encoded = value;
                break;
            }
        }

        if (string.IsNullOrWhiteSpace(encoded))
        {
            throw new InvalidDataException("The editor did not provide PDF data to save.");
        }

        int commaIndex = encoded.IndexOf(',');
        if (encoded.StartsWith("data:", StringComparison.OrdinalIgnoreCase) && commaIndex >= 0)
        {
            encoded = encoded[(commaIndex + 1)..];
        }

        long estimatedBytes = (encoded.Length / 4L) * 3L;
        if (estimatedBytes > MaximumPdfBytes)
        {
            throw new InvalidDataException("The edited PDF is larger than the 512 MB desktop save limit.");
        }

        string suggestedName = GetSuggestedFileName(message);
        var dialog = new SaveFileDialog
        {
            Title = "Save edited PDF",
            FileName = suggestedName,
            DefaultExt = ".pdf",
            AddExtension = true,
            OverwritePrompt = true,
            Filter = "PDF document (*.pdf)|*.pdf"
        };

        if (dialog.ShowDialog(this) != true)
        {
            PostMessage(new { type = "nativeSaveResult", success = false, canceled = true });
            return;
        }

        byte[] pdfBytes = Convert.FromBase64String(encoded);
        if (pdfBytes.LongLength > MaximumPdfBytes)
        {
            throw new InvalidDataException("The edited PDF is larger than the 512 MB desktop save limit.");
        }

        await File.WriteAllBytesAsync(dialog.FileName, pdfBytes);
        PostMessage(new
        {
            type = "nativeSaveResult",
            success = true,
            canceled = false,
            path = dialog.FileName
        });
    }

    private void ShowPdfPrintPreview()
    {
        try
        {
            EditorWebView.CoreWebView2.ShowPrintUI(CoreWebView2PrintDialogKind.Browser);
        }
        catch (Exception ex)
        {
            PostMessage(new { type = "nativePrintError", error = ex.Message });
        }
    }

    private static string GetSuggestedFileName(JsonElement message)
    {
        const string defaultFileName = "edited-document.pdf";
        string fileName = defaultFileName;
        string? supplied;
        if ((TryGetString(message, "fileName", out supplied) ||
             TryGetString(message, "suggestedName", out supplied) ||
             TryGetString(message, "suggestedFileName", out supplied)) &&
            !string.IsNullOrWhiteSpace(supplied))
        {
            fileName = Path.GetFileName(supplied) ?? defaultFileName;
        }

        foreach (char invalid in Path.GetInvalidFileNameChars())
        {
            fileName = fileName.Replace(invalid, '_');
        }

        if (string.IsNullOrWhiteSpace(fileName))
        {
            fileName = defaultFileName;
        }
        else if (!fileName.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
        {
            fileName += ".pdf";
        }

        return fileName;
    }

    private static bool TryGetString(JsonElement element, string propertyName, out string? value)
    {
        value = null;
        if (!element.TryGetProperty(propertyName, out JsonElement property) ||
            property.ValueKind != JsonValueKind.String)
        {
            return false;
        }

        value = property.GetString();
        return value is not null;
    }

    private void Core_NewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        OpenExternalUrl(e.Uri);
    }

    private void Core_NavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (e.Uri.Equals(AppEntryUrl, StringComparison.Ordinal) ||
            e.Uri.Equals("about:blank", StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        e.Cancel = true;
        OpenExternalUrl(e.Uri);
    }

    private void Core_NavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (e.IsSuccess)
        {
            return;
        }

        ShowStartupError($"The editor page could not be loaded ({e.WebErrorStatus}).");
    }

    private static void OpenExternalUrl(string? url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out Uri? uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
        {
            return;
        }

        Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    }

    private void PostMessage(object payload)
    {
        if (_closed || EditorWebView.CoreWebView2 is null)
        {
            return;
        }

        EditorWebView.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(payload));
    }

    private static string GetFriendlyError(Exception exception)
    {
        string message = exception.Message;
        if (exception is WebView2RuntimeNotFoundException)
        {
            message = "Microsoft Edge WebView2 Runtime was not found on this PC.";
        }

        return message;
    }

    private void ShowStartupError(string message)
    {
        ErrorMessage.Text = message;
        LoadingPanel.Visibility = Visibility.Collapsed;
        ErrorPanel.Visibility = Visibility.Visible;
        StartupOverlay.Visibility = Visibility.Visible;
    }

    private async void RetryButton_Click(object sender, RoutedEventArgs e)
    {
        await InitializeEditorAsync();
    }

    private void WebsiteButton_Click(object sender, RoutedEventArgs e)
    {
        OpenExternalUrl("https://cloudcoresoft.com/");
    }
}
