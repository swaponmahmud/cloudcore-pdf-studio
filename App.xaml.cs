using System.Windows;

namespace CloudCorePdfStudio;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        if (e.Args is [WindowsPdfDefaults.SetupArgument])
        {
            bool opened = WindowsPdfDefaults.TryOpen();
            if (!opened)
            {
                MessageBox.Show(WindowsPdfDefaults.ManualSteps, "Set PDF default", MessageBoxButton.OK, MessageBoxImage.Information);
            }

            Shutdown(opened ? 0 : 1);
            return;
        }

        var window = new MainWindow(e.Args.FirstOrDefault());
        MainWindow = window;
        window.Show();
    }
}
