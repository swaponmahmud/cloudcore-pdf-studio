# CloudCore PDF Studio 1.5.0

- A single Setup installs PDF Studio and the CloudCore PDF Printer queue for creating PDFs from Windows apps.
- The **PDF Printer** toolbar button opens queue status, Windows printing preferences, and test PDF settings for A4, Letter, portrait, and landscape.
- **Open after saving** opens a test page directly in Studio.
- **About → Check for Updates** shows your installed version and opens the latest stable GitHub release when a newer build is available.

Close Studio before upgrading and run the Windows x64 setup. In other apps, select **CloudCore PDF Printer** in the print dialog and choose a destination when Windows prompts for it.

The primary setup checks for Microsoft .NET Desktop Runtime 10 and WebView2 and downloads missing prerequisites. The Lite installer uses compatible runtimes already installed. The installers are unsigned.
