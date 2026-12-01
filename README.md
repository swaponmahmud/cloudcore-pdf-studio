# CloudCore PDF Studio

CloudCore PDF Studio is a local-first Windows PDF reader and visual editor from CloudCoreSoft. It keeps opened documents on the PC and supports Bangla and English text, images, drawing, signatures, company details, search, thumbnails, zoom, and printing.

## Read, print, and edit

The English interface opens each PDF in Reader Mode. Use **Open PDF** to choose a file, or drop it into the window. Scroll the main view to read all pages in order. The page indicator follows your position, and clicking a thumbnail jumps to that page. Hold **Ctrl** and scroll over the document to zoom. Use **Print** or **Ctrl+P** to preview and print the full document.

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

Close CloudCore PDF Studio before upgrading. Run `CloudCore-PDF-Studio-Lite-1.3.0-win-x64.exe` with administrator approval. Lite uses the x64 .NET Desktop Runtime 10 and Microsoft Edge WebView2 Runtime already installed on your PC. Setup checks for both prerequisites. Once installed, open **CloudCore PDF Studio** from Start. Remove it from **Settings → Apps → Installed apps**.

To open PDFs with Studio by default, choose **Set as Default** in the app. In Windows **Default apps**, select **CloudCore PDF Studio** for `.pdf`. After this one-time selection for your Windows account, double-clicking a PDF in File Explorer opens it in Reader Mode.

## Build the installer

```powershell
.\Build.ps1
```

The Lite setup EXE is written to `artifacts\cloudcore-pdf-studio`. The build uses the .NET 10 SDK and WiX 6. Build with `-Edition Full` to package both runtimes. The Full build caches the signed Microsoft WebView2 redistributable after the first download and accepts a local copy via `-WebView2Installer`. Use `-OutputPath` to also copy the published app to a specified directory.

## Privacy

PDF rendering and editing happen locally inside the desktop app. Documents are not uploaded to CloudCoreSoft. Company profile and signature preferences are stored in the app's local WebView2 profile for the current Windows user.

## Included open-source components

- Mozilla PDF.js 6.5.438 - Apache-2.0
- pdf-lib 1.17.1 - MIT
- Microsoft WebView2 SDK 1.0.4370.26 - Microsoft license
- Noto Sans Bengali - SIL Open Font License 1.1

See `Web\fonts\OFL.txt` and the license files distributed with PDF.js support assets.
