# CloudCore PDF Studio

CloudCore PDF Studio is a local-first Windows PDF reader and visual editor from CloudCoreSoft. It keeps opened documents on the PC and supports Bangla and English text, images, drawing, signatures, company details, search, thumbnails, zoom, and printing.

## Read, print, and edit

The English interface opens each PDF in Reader Mode. Use **Open PDF** to choose a file, or drop it into the window. Scroll the main view to read all pages in order. The page indicator follows your position, and clicking a thumbnail jumps to that page. Hold **Ctrl** and scroll over the document to zoom. Use **Print** or **Ctrl+P** to preview and print the full document.

## Create PDFs from other Windows apps

PDF Studio Setup adds **CloudCore PDF Printer** to Windows. In Word, Excel, a browser, or another Windows app, press **Ctrl+P**, select **CloudCore PDF Printer**, and choose where to save the PDF in the Windows dialog.

In Studio, open **PDF Printer** to check the queue, open Windows printing preferences, or save a test PDF on A4 or Letter in portrait or landscape. Choose **Open after saving** to open the test PDF in Studio. Use **Open PDF** to open files saved by other apps.

The printer uses the Windows Print Spooler and Microsoft's inbox Print to PDF driver. If printer status shows unavailable, check the spooler and Microsoft Print to PDF feature, then run Setup to repair the installation. A restart may be required if Windows enables the feature.

To copy PDF text, drag across it in Reader Mode and press **Ctrl+C**. This supports Bangla and English when the PDF includes extractable text. Image-only pages need OCR before their text can be selected.

Choose **Edit Mode** in the top bar to edit the current page. **Reader Mode** returns to continuous scrolling on that page and keeps your edits visible. **Save a Copy** exports the edited PDF.

## Select and edit part of a page

Choose **Area Select** in Edit Mode and drag a box around the content. Choose **Select Full Page** or press **Ctrl+A** outside a text field to select all content on the current page.

- **Edit Selection** covers the selected area and copies the available text to Properties for editing in Bangla or English.
- **Move Selection** prepares a snapshot of the selected content. Drag inside the selection to place it elsewhere on the page.
- **Replace with Image** covers the selection and places an image inside it.
- **Delete Selection** or **Delete** covers the selected content. **Ctrl+Z** reverses the action, and **Esc** clears the selection.

## What the editor can do

- Open PDF files locally, search text, browse thumbnails, zoom, rotate the view, and print.
- Add or visually replace Bangla/English text using the bundled Noto Sans Bengali font.
- Add, move, resize, duplicate, reorder, or remove image and text overlays.
- Cover an existing area, highlight content, and add freehand drawing.
- Draw or upload a reusable visual signature.
- Save a CloudCoreSoft company profile, logo, signature, and website, then insert them into a document.
- Undo/redo edits and save an edited copy while leaving the original file unchanged.

## Editing model and important limits

PDF pages contain positioned drawing commands rather than ordinary paragraphs. This app therefore edits existing page content with **cover-and-replace** overlays. The visible result is updated, but the original hidden text may remain searchable. Whiteout is not secure redaction. Scanned PDFs require OCR before their text can be selected. Exporting an edited copy may invalidate an existing cryptographic PDF signature.

The signature tool creates a visual signature image. It does not create a certificate-backed digital signature.

## Run from source

On Windows, install the .NET 10 SDK and Microsoft Edge WebView2 Runtime. From the project directory, run:

```powershell
.\Run.ps1
```

The repository includes the web assets needed to build and run. To refresh the PDF.js and pdf-lib bundles, use `pnpm install --frozen-lockfile` followed by `pnpm run vendor`. Run `pnpm run verify` to check the web assets.

## Windows installer

Close CloudCore PDF Studio before upgrading. Run `CloudCore-PDF-Studio-Setup-1.5.0-win-x64.exe` with administrator approval. The primary setup checks for a compatible x64 Microsoft .NET Desktop Runtime 10 and Microsoft Edge WebView2 Runtime. It downloads missing prerequisites from Microsoft and verifies each package before running it. The Lite installer uses runtimes already installed on the PC. After setup, open **CloudCore PDF Studio** from Start. Remove it from **Settings → Apps → Installed apps**.

When upgrading a PC with the standalone CloudCore PDF Printer, Studio Setup can take over its compatible printer queue. Once **PDF Printer** in Studio shows it is ready, you can remove the standalone app through Windows Settings.

On the setup completion screen, choose **PDF Default**. In Windows **Default apps**, choose **CloudCore PDF Studio** for `.pdf` and confirm. Windows applies this selection to your account. PDF files then use the Studio file icon in Explorer and open in Reader Mode when double-clicked. You can also open the same settings page later using **Set as Default** in the app.

## Check for updates

Choose **About → Check for Updates**. Studio checks the latest stable GitHub release and compares it with your installed version. If an update is available, choose **View Release** to open its GitHub page. Download the primary Windows x64 Setup, close Studio, and run it to upgrade.

## Build the installer

```powershell
.\Build.ps1
```

The primary online Setup EXE is written to `artifacts\cloudcore-pdf-studio`. The build uses the .NET 10 SDK and WiX 6. Use `-Edition Lite` for setup with preinstalled runtimes or `-Edition Full` for offline setup with both runtimes included. The Full build caches the signed Microsoft WebView2 redistributable after the first download and accepts a local copy via `-WebView2Installer`. Use `-OutputPath` to also copy the published app to a specified directory.

## Privacy

PDF rendering and editing happen locally inside the desktop app. Documents are not uploaded to CloudCoreSoft. Company profile and signature preferences are stored in the app's local WebView2 profile for the current Windows user. Checking for updates sends a request for public release information to GitHub. The version comparison happens on your PC.

## Included open-source components

- Mozilla PDF.js 6.5.438 - Apache-2.0
- pdf-lib 1.17.1 - MIT
- Microsoft WebView2 SDK 1.0.4370.26 - Microsoft license
- Noto Sans Bengali - SIL Open Font License 1.1

See `Web\fonts\OFL.txt` and the license files distributed with PDF.js support assets.
