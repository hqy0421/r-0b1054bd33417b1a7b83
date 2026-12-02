const el = id => document.getElementById(id);
const address = ({ sheet, option, edition, component }) => `${sheet}/${option}/${edition}/${component}`;
const selection = ({ sheet, option }) => `${sheet}/${option}`;
const svgNS = "http://www.w3.org/2000/svg";

let workspace;
let candidate;
let current;
let previous;
let selected;
let busy = false;
let loadToken = 0;
let hitToken = 0;
let hidden = new Set();
const blockerLabel = {
  review: "Review required",
  clash: "Unresolved clash",
  "missing-reference": "Missing reference",
  "inactive-reference": "Reference edition outside candidate",
  "reference-cycle": "Reference cycle"
};

function node(tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}

function say(message, error = false) {
  const status = el("status");
  status.textContent = message;
  status.classList.toggle("error", error);
}

async function request(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed");
  return result;
}

function updateButtons() {
  el("sheet").disabled = busy || !workspace;
  el("option").disabled = busy || !workspace;
  el("edition").disabled = busy || !workspace;
  const displayed = current && current.sheet === el("sheet").value && current.option === el("option").value &&
    current.edition === el("edition").value;
  const active = displayed && workspace?.active[selection(current)] === current.edition;
  el("reload").disabled = busy;
  el("import-file").disabled = busy || !workspace;
  el("activate").disabled = busy || !displayed || active;
  el("save-review").disabled = busy || !active || !selected;
  el("issue").disabled = busy || !candidate?.canIssue;
  for (const button of el("clashes").querySelectorAll("button")) button.disabled = busy;
}

async function write(command, body, message, onSaved) {
  if (busy || !workspace) return;
  busy = true;
  updateButtons();
  try {
    const result = await request(`/api/${command}`, { ...body, generation: workspace.generation });
    onSaved?.(result);
    await refresh();
    say(message);
  } catch (error) {
    say(error.message, true);
  } finally {
    busy = false;
    updateButtons();
  }
}

function drawShape(target, part, color, isSelected, ghost) {
  const polygon = document.createElementNS(svgNS, "polygon");
  polygon.setAttribute("points", part.siteOutline.map(point => point.join(",")).join(" "));
  polygon.setAttribute("stroke", color);
  polygon.setAttribute("fill", ghost ? "none" : `${color}42`);
  if (isSelected) polygon.setAttribute("data-selected", "");
  const title = document.createElementNS(svgNS, "title");
  title.textContent = part.label;
  polygon.append(title);
  target.append(polygon);
}

function renderPlan() {
  const currentGroup = el("parts");
  const priorGroup = el("prior");
  currentGroup.replaceChildren();
  priorGroup.replaceChildren();
  const componentMenu = el("visible-component");
  componentMenu.replaceChildren(new Option("Choose a component", ""));
  if (!current) return;

  const compare = el("overlay").checked && previous;
  const points = [current, ...(compare ? [previous] : [])].flatMap(drawing => drawing.parts.flatMap(part => part.siteOutline));
  const [left, top, width, height] = points.length ? bounds(points) : [0, 0, 200, 130];
  el("plan").setAttribute("viewBox", [left, top, width, height].join(" "));
  for (const [name, value] of Object.entries({ x: left, y: top, width, height })) {
    el("grid-plane").setAttribute(name, value);
  }
  for (const layer of current.layers) {
    if (hidden.has(layer.id)) continue;
    if (compare) for (const part of previous.parts.filter(item => item.layer === layer.id)) {
      drawShape(priorGroup, part, "#c2d3d8", false, true);
    }
    for (const part of current.parts.filter(item => item.layer === layer.id)) {
      drawShape(currentGroup, part, layer.color, selected?.id === part.id, false);
      componentMenu.add(new Option(part.label, part.id));
    }
  }
  componentMenu.value = selected?.id ?? "";
}

function bounds(points) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const margin = Math.max(1, Math.max(right - left, bottom - top) * .08);
  return [left - margin, top - margin, right - left + 2 * margin, bottom - top + 2 * margin];
}

function renderComponent() {
  const detail = el("component");
  detail.replaceChildren();
  if (!current || !selected) {
    detail.textContent = "Select a component on the plan.";
  } else {
    const { sheet, option, edition } = current;
    const ref = { sheet, option, edition, component: selected.id };
    const row = candidate?.rows.find(item => address(item.target) === address(ref));
    detail.append(node("strong", selected.label), node("p", `${address(ref)} · ${selected.layer}`));
    const basis = row?.review;
    detail.append(node("p", basis
      ? `${basis.decision} · source ${address(basis.target)} #${basis.serial} · ${basis.note}`
      : workspace.active[selection(current)] === edition ? "Awaiting review" : "Edition outside the release candidate"));
    for (const link of selected.refs) detail.append(node("p", `Reference ${address(link)}`));
    const fingerprint = node("small", `Geometry ${selected.fingerprint}`);
    fingerprint.className = "muted";
    detail.append(fingerprint);
  }
  updateButtons();
}

function renderLayers() {
  const layers = el("layers");
  layers.replaceChildren();
  for (const layer of current.layers) {
    const label = node("label", layer.label);
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !hidden.has(layer.id);
    label.prepend(box, " ");
    box.addEventListener("change", () => {
      hitToken++;
      if (box.checked) hidden.delete(layer.id);
      else hidden.add(layer.id);
      if (selected?.layer === layer.id && !box.checked) selected = undefined;
      renderPlan();
      renderComponent();
    });
    layers.append(label);
  }
}

async function loadDrawing(restoreComponent, token = ++loadToken) {
  hitToken++;
  const query = new URLSearchParams({ sheet: el("sheet").value, option: el("option").value, edition: el("edition").value });
  const result = await request(`/api/drawing?${query}`);
  if (token !== loadToken) return;
  hitToken++;
  const changed = !current || current.sheet !== result.drawing.sheet || current.option !== result.drawing.option ||
    current.edition !== result.drawing.edition;
  if (changed) {
    hidden = new Set();
    el("review").elements.note.value = "";
  }
  ({ drawing: current, previous } = result);
  selected = current.parts.find(part => part.id === restoreComponent && !hidden.has(part.layer));
  renderLayers();
  renderPlan();
  renderComponent();
}

function renderOptions(preferred) {
  const entries = workspace.catalog.filter(drawing => drawing.sheet === el("sheet").value);
  el("option").replaceChildren(...[...new Set(entries.map(drawing => drawing.option))]
    .map(option => new Option(`Option ${option}`, option)));
  el("option").value = preferred && entries.some(entry => entry.option === preferred)
    ? preferred : entries[0]?.option ?? "";
}

function renderEditions(preferred) {
  const entries = workspace.catalog.filter(drawing =>
    drawing.sheet === el("sheet").value && drawing.option === el("option").value);
  el("edition").replaceChildren(...entries.map(drawing => new Option(drawing.edition, drawing.edition)));
  const selectedEdition = workspace.active[`${el("sheet").value}/${el("option").value}`];
  el("edition").value = preferred && entries.some(entry => entry.edition === preferred)
    ? preferred : selectedEdition ?? entries.at(-1)?.edition ?? "";
}

function renderCandidate() {
  el("candidate").textContent = candidate.selected.map(d => `Option ${d.option} · ${d.sheet}/${d.edition}`).join(" · ");
  el("blockers").replaceChildren(...candidate.blockers.map(item =>
    node("li", `${blockerLabel[item.kind]} · ${item.path.join(" → ")}`)));
  const list = el("clashes");
  list.replaceChildren();
  for (const clash of candidate.clashes) {
    const row = node("div", clash.ends.map(address).join(" ↔ "));
    row.className = "clash";
    if (clash.resolution) {
      row.append(node("p", clash.resolution.note));
    } else {
      const form = document.createElement("form");
      const input = document.createElement("input");
      input.required = true;
      input.maxLength = 1000;
      input.setAttribute("aria-label", "Clash resolution note");
      const button = node("button", "Record resolution");
      form.append(input, button);
      form.addEventListener("submit", event => {
        event.preventDefault();
        void write("resolve", { clash: clash.id, note: input.value }, "Clash resolution recorded.");
      });
      row.append(form);
    }
    list.append(row);
  }
  updateButtons();
}

function renderArchive() {
  el("archive").replaceChildren(...workspace.packages.map(record => {
    const item = node("li", record.sheets.join(" · "));
    const detail = node("small", `${record.issuedAt} · ${record.id.slice(0, 12)}`);
    const path = `/api/releases/${record.id}`;
    const download = node("a", "Download");
    download.href = path;
    const inspect = node("button", "Evidence");
    inspect.addEventListener("click", async () => {
      try {
        const rows = await request(`${path}/evidence`);
        const list = document.createElement("ul");
        for (const row of rows) {
          const refs = row.references.length ? ` · references ${row.references.join(", ")}` : "";
          list.append(node("li", `${row.at} · source ${row.basis ?? "unavailable"}${refs}`));
        }
        el("evidence").replaceChildren(node("h3", `Evidence · ${record.id.slice(0, 12)}`), list);
      } catch (error) {
        say(error.message, true);
      }
    });
    item.append(document.createElement("br"), detail, document.createElement("br"), download, inspect);
    return item;
  }));
}

async function refresh() {
  const token = ++loadToken;
  const [next, preview] = await Promise.all([request("/api/workspace"), request("/api/preview")]);
  if (token !== loadToken) return;
  if (next.generation !== preview.generation) throw new Error("Workspace changed during reload. Reload again.");
  const sheet = el("sheet").value;
  const option = el("option").value;
  const edition = el("edition").value;
  const part = selected?.id;
  workspace = next;
  candidate = preview;
  const sheets = new Map(next.catalog.map(item => [item.sheet, `${item.sheet} · ${item.discipline}`]));
  el("sheet").replaceChildren(...[...sheets].map(([id, label]) => new Option(label, id)));
  if (sheets.has(sheet)) el("sheet").value = sheet;
  renderOptions(option);
  renderEditions(edition);
  renderCandidate();
  renderArchive();
  await loadDrawing(part, token);
}

el("plan").addEventListener("click", async event => {
  if (!current) return;
  const token = ++hitToken;
  const { sheet, option, edition, layers } = current;
  const transform = el("plan").getScreenCTM();
  if (!transform) return;
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
  const query = new URLSearchParams({ sheet, option, edition, x: point.x, y: point.y });
  for (const layer of layers) if (!hidden.has(layer.id)) query.append("layer", layer.id);
  try {
    const result = await request(`/api/hit?${query}`);
    if (token !== hitToken) return;
    selected = result.parts[0];
    renderPlan();
    renderComponent();
  } catch (error) {
    if (token === hitToken) say(error.message, true);
  }
});

const report = error => say(error.message, true);
el("sheet").addEventListener("change", () => {
  renderOptions();
  renderEditions();
  updateButtons();
  void loadDrawing().catch(report);
});
el("option").addEventListener("change", () => { renderEditions(); updateButtons(); void loadDrawing().catch(report); });
el("edition").addEventListener("change", () => { updateButtons(); void loadDrawing().catch(report); });
el("overlay").addEventListener("change", renderPlan);
el("visible-component").addEventListener("change", event => {
  hitToken++;
  selected = current?.parts.find(part => part.id === event.target.value);
  renderPlan();
  renderComponent();
});
el("reload").addEventListener("click", () => { void refresh().then(() => say("Workspace reloaded.")).catch(report); });
el("activate").addEventListener("click", () => {
  if (current) void write("select", { sheet: current.sheet, option: current.option, edition: current.edition },
    "Release candidate updated.");
});
el("review").addEventListener("submit", event => {
  event.preventDefault();
  if (!selected || !current) return;
  const { sheet, option, edition } = current;
  const form = new FormData(event.currentTarget);
  void write("review", {
    target: { sheet, option, edition, component: selected.id }, fingerprint: selected.fingerprint,
    decision: form.get("decision"), note: form.get("note")
  }, "Conclusion recorded.", () => { el("review").elements.note.value = ""; });
});
el("issue").addEventListener("click", () => { void write("issue", {}, "Review package issued."); });
el("import-file").addEventListener("change", async event => {
  const [file] = event.target.files;
  if (!file) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error("Plan payload exceeds 2 MiB");
    const drawing = JSON.parse(await file.text());
    await write("import", { drawing }, "Edition loaded. Select its sheet and edition to inspect it.");
  } catch (error) {
    report(error);
  } finally {
    el("import-file").value = "";
  }
});
updateButtons();
void refresh().catch(report);
