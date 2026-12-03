using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace CloudCorePdfStudio;

internal static class WindowsPdfDefaults
{
    internal const string SetupArgument = "--set-pdf-default";
    internal const string ManualSteps = "Open Windows Settings > Apps > Default apps, search for .pdf, and choose CloudCore PDF Studio.";
    private const string RegisteredAppName = "CloudCore PDF Studio";
    private const string DefaultAppsUri = "ms-settings:defaultapps";
    private const int ShcneAssocChanged = 0x08000000;
    private const uint ShcnfIdList = 0;

    internal static bool TryOpen()
    {
        // Let the Shell refresh after Setup registers the PDF handler.
        SHChangeNotify(ShcneAssocChanged, ShcnfIdList, IntPtr.Zero, IntPtr.Zero);

        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000) &&
            TryLaunch($"{DefaultAppsUri}?registeredAppMachine={Uri.EscapeDataString(RegisteredAppName)}"))
        {
            return true;
        }

        return TryLaunch(DefaultAppsUri);
    }

    private static bool TryLaunch(string uri)
    {
        try
        {
            using Process? process = Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true });
            return true;
        }
        catch (Exception ex) when (ex is Win32Exception or InvalidOperationException)
        {
            return false;
        }
    }

    [DllImport("shell32.dll", ExactSpelling = true)]
    private static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);
}
