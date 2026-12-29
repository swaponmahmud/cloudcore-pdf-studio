using System.ComponentModel;
using System.Drawing.Printing;
using System.IO;
using System.Text.Json;
using System.Windows.Threading;
using Microsoft.Win32;

namespace CloudCorePdfStudio;

public partial class MainWindow
{
    private bool _savingPrinterTest;

    protected override void OnClosing(CancelEventArgs e)
    {
        base.OnClosing(e);
        if (_savingPrinterTest)
        {
            e.Cancel = true;
        }
    }

    private async Task ReportPdfPrinterStatusAsync(bool openPreferences)
    {
        bool ready = false;
        string? error = null;
        try
        {
            ready = await Task.Run(PdfPrinter.IsReady);
            if (ready && openPreferences && !_closed)
            {
                PdfPrinter.ShowPreferences();
            }
        }
        catch (Exception ex)
        {
            error = openPreferences ? $"Could not open printing preferences. {ex.Message}" : ex.Message;
        }
        PostMessage(new { type = "pdfPrinterStatusResult", ready, error });
    }

    private static bool ReadFlag(JsonElement message, string name)
        => message.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.True;

    private async Task SavePrinterTestAsync(JsonElement message)
    {
        if (_savingPrinterTest)
        {
            return;
        }
        if (!TryGetString(message, "paper", out string? paper) || paper is not ("A4" or "Letter"))
        {
            PostMessage(new { type = "pdfPrinterTestResult", success = false, error = "Choose A4 or Letter." });
            return;
        }

        PaperKind kind = paper == "A4" ? PaperKind.A4 : PaperKind.Letter;
        bool landscape = ReadFlag(message, "landscape");
        bool openAfterSaving = ReadFlag(message, "openAfterSaving");
        _savingPrinterTest = true;
        try
        {
            // Let WebView2's message callback return before opening a modal Windows dialog.
            await Dispatcher.Yield(DispatcherPriority.Background);
            if (_closed)
            {
                return;
            }

            var dialog = new SaveFileDialog
            {
                Title = "Save PDF Printer test page",
                FileName = "CloudCore PDF Printer Test.pdf",
                DefaultExt = ".pdf",
                Filter = "PDF document (*.pdf)|*.pdf",
                AddExtension = true,
                OverwritePrompt = true,
                CheckPathExists = true
            };
            if (dialog.ShowDialog(this) != true)
            {
                PostMessage(new { type = "pdfPrinterTestResult", success = false, canceled = true });
                return;
            }

            string path = dialog.FileName;
            if (!Path.GetExtension(path).Equals(".pdf", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException("Choose a filename ending in .pdf.");
            }
            bool replaceExisting = File.Exists(path);
            await Task.Run(() => PdfPrinter.SaveTestPage(path, kind, landscape, replaceExisting));
            PostMessage(new { type = "pdfPrinterTestResult", success = true, path });
            if (openAfterSaving && !_closed)
            {
                OfferPdf(path);
            }
        }
        catch (Exception ex)
        {
            PostMessage(new { type = "pdfPrinterTestResult", success = false, error = ex.Message });
        }
        finally
        {
            _savingPrinterTest = false;
        }
    }
}
