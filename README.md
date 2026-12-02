# SheetVerdict

SheetVerdict is a local coordination workbench for reviewing synthetic architectural, structural and mechanical plan sheets. It registers vector outlines to site coordinates, ties conclusions to edition-specific geometry, and issues a reproducible review package after cross-sheet checks.

## Run

Requires Node.js 22.18 or later. The application and tests use Node built-ins and run without dependency downloads.

```sh
npm start
npm test
```

Open http://127.0.0.1:4177/ after starting the application. The server listens on loopback. Use one process per workspace state file. Writes go to `var/workspace.json` by default. Set `SHEETVERDICT_STATE` to a different file to start a clean workspace, or `PORT` to change the listener.

## Try the North Hall review

1. Choose A101 option A, r2. Toggle **Previous edition** to compare its rotated local drawing against r1 in site coordinates. Click the North partition or select it from **Visible component** to see its r1 approval basis. Hiding Partitions removes those parts from hit testing.
2. Select each half of the divided service core, add a review note, and accept it. The west half carries the original `core` ID and requires a new conclusion.
3. Read each unresolved cross-discipline clash and enter a resolution note. The default candidate contains two clashes. Switch to M101 r2 to inspect the reroute. Preview state follows the edition explicitly chosen with **Use for release**.
4. Issue the complete candidate. **Evidence** shows which exact review supplied each conclusion and which addresses were used as references. **Download** delivers the frozen drawing geometry, controls and review evidence. Selecting a different live edition leaves prior packages usable.

## Design options

Two design options for the same sheet can be reviewed side by side. An imported drawing carries an `option` identifier (default `A`); its internal identity is `sheet/option/edition`, so option A and option B may both use the external edition number `r2` without colliding in the catalog or in evidence. Approval inheritance walks only the preceding edition of the same option, and never borrows a conclusion recorded against the other option. Cross-sheet references name the option they point at. Only one option of a sheet can be selected for release at a time; choosing one retires the other's selection, and an addressed reference remains bound to its own option.

## Drawing input

**Load vector edition** imports one JSON object in the shape of each member of `fixtures/north-hall.json` → `drawings`. Control points give local and site coordinates in site plotting units. The baseline accepts convex vector outlines with finite coordinates, named layers and positive-scale similarity registration. Reference addresses carry sheet, option, edition and component; an omitted option defaults to the importing drawing's option. An existing sheet/option/edition cannot be overwritten. Import creates a catalog entry. **Use for release** selects it for the candidate.

Layer order and component order determine the top hit. Only positive-area intersections of occupancy outlines across different disciplines count as clashes. Contact along an edge is allowed. Approval inheritance uses a one-to-one overlap with the preceding edition of the same option and matching site fingerprints, occupancy and reference addresses. A locally recorded conclusion takes precedence. Release follows exact active references and blocks cycles, missing, inactive or other-option references, unresolved clashes and components without acceptance. The workspace generation prevents an old preview or review write from silently replacing newer state.
