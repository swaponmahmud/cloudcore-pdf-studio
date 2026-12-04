# CloudCore PDF Studio 1.4.1

- Fix blank pages in scanned PDFs that use CCITT or JBIG2 image compression. The PDF renderer now loads its bundled decoder assets from the same paths in Reader and Edit modes.

The previous release added the following features.

- Select and copy Bangla and English text in Reader Mode using Ctrl+C.
- Open About from the toolbar to see the publisher and company website.
- Use the primary Windows x64 online installer to check for and install missing Microsoft runtimes. The Lite installer is available for computers with compatible runtimes already installed.

Close Studio before upgrading and run the new setup. To make Studio your default PDF app, use **PDF Default** at the end of setup and confirm the choice in Windows Settings.

Copying requires an extractable PDF text layer. Image-only scans need OCR. PDF content covered with the editing tools may still be searchable or copyable in the exported file. The installers are unsigned.

The 1.4.1 rendering fix was verified on Windows 10 x64 with a 49-page CCITT scan. Windows 11 and fresh prerequisite installation were outside the test coverage for this release.
