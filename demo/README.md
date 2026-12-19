# File Browser Plus samples

Open this folder in VS Code. Open [stations.parquet](data/stations.parquet) directly to see the grid. Right-click [field-guide.html](field-guide.html) and choose **Preview with File Browser Plus**, or use **Open With… → File Browser Plus Preview**. To browse a folder, right-click it and choose **Browse in File Browser Plus**.

| Sample | What to check |
| --- | --- |
| [HTML field guide](field-guide.html) | Inspect the styled chart, expand the survey note, and play the local field recordings. |
| [Markdown field guide](field-guide.md) | Open Contents, follow a heading, and inspect the depth table, highlighted JSON block and collection checklist. |
| [Images](images/) | The chart has three stations. The GIF moves a marker between them. |
| [Audio](audio/) | Play a three-note chime, including the Opus, SILK and Tencent-style AUD voice notes, plus CAF and 3GA recordings. |
| [Video](video/) | The moving test chart can be played and scrubbed. The chat-message MP4 also contains an audio track. |
| [Two-page PDF](pdf/survey.pdf) | Page two gives the North, Pier and Channel readings. |
| [Archives](archives/) | Open the same CSV or JSON from ZIP, 7z, RAR or compressed TAR. In [preview-files.zip](archives/preview-files.zip), open `guide.md` for its image and CSV link, render `templates/station.ejs` with its partial, or browse the nested TAR and return with **Back to archive**. |
| [Design](design/) | PSD and PSB contain a 720 × 420 composite. The Sketch document contains the same chart on its artboard and in its saved preview. The Figma and XD artboards contain editable bars for the three stations. |
| [Models](models/) | Orbit the five-vertex harbor marker. The glTF file references its sibling marker.bin. Compare the FBX, Draco and Meshopt versions of the same marker. |
| [Data](data/) | Compare CSV, TSV and Parquet, expand the station array in survey.json, or page through the 720 synthetic observations in harbor-log.sqlite. Search for “Echo sounder” with full database search enabled to find the stations table. |
| [Microsoft Office](office/) | Word has a readings table, Excel has two sheets and PowerPoint has two slides. The illustrated Word and PowerPoint documents also contain the chart. |
| [WPS Office](wps/) | Open `harbor.wps`, `soundings.et` and `briefing.dps`. WPS Office 12.1.2.29183 saved and reopened all three. |
| [OpenOffice](openoffice/) | Inspect the same survey in Writer, Calc, Impress and Draw documents saved by Apache OpenOffice 4.1.17. |
| [Office 97–2003](office/) | Compare the DOC paragraphs, XLS sheet values and PPT slide order with the newer copies. |
| [Documents](documents/) | Read a saved email in EML and MSG, browse a two-chapter EPUB and a two-page scan, or inspect the field notes, OFD report and route diagrams. |
| [Apple iWork](iwork/) | Compare the survey text in Pages, the depth reading in Numbers and the two slides in Keynote. |
| [EJS template](templates/station.ejs) | Open the preview, change the survey title and station names under **Preview variables**, and render it again. |

Use **Browse in File Browser Plus** on this folder to try filtering and sorting. Create an empty test folder with **New folder**, inspect its properties, then delete that test folder to try the confirmation dialog.
