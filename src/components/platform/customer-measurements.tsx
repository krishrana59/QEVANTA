"use client";
import { useState } from "react";
import { platform } from "@/lib/platform";
import { crmProfile, crmSnapshots, formatCrmDate, maxOrderMeasurements, type Measurement, type MeasurementDraft } from "@/lib/crm";
import { usePlatformRead } from "./shared";
import { OwnerEmpty, OwnerLoading } from "./owner-ui";
import { LoadProblem } from "../live/queue-ui";
import { ResultMessage, useOrderAction } from "../orders/use-order-action";

const presets = ["Shoulder", "Bust / chest", "Waist", "Hip", "Sleeve length", "Armhole", "Neck depth", "Garment length"];
const fieldKey = (name: string) => {
  const key = name.trim().toLowerCase();
  return ["chest", "bust", "bust/chest"].includes(key) ? "bust / chest" : key;
};
type Version = MeasurementDraft & { updated_at: string };
export function MeasurementValues({ value }: { value: Version }) {
  return <>
    <p className="owner-muted">Updated {formatCrmDate(value.updated_at)}</p>
    <dl className="owner-measure-fields">{Object.entries(value.fields).map(([name, amount]) => (
      <div key={name}><dt>{name}</dt><dd>{amount} {value.unit}</dd></div>
    ))}</dl>
    {value.notes && <p>{value.notes}</p>}
  </>;
}

type Snapshot = { id: string; version: number };
type WriteMeasurement = { shop: string; customer: string; profile?: Measurement; onSaved: (selection: Snapshot, label: string) => void };
type DraftMeasurement = { draft?: MeasurementDraft; onDraft: (draft: MeasurementDraft) => void };
function MeasurementEditor(props: (WriteMeasurement | DraftMeasurement) & { onCancel: () => void }) {
  const profile = "onDraft" in props ? props.draft : props.profile;
  const [label, setLabel] = useState(profile?.label ?? "");
  const [unit, setUnit] = useState<MeasurementDraft["unit"]>(profile?.unit ?? "cm");
  const [notes, setNotes] = useState(profile?.notes ?? "");
  const [standard, setStandard] = useState(() => presets.map(preset => {
    const match = Object.entries(profile?.fields ?? {}).find(([name]) => fieldKey(name) === fieldKey(preset));
    return {name: match?.[0] ?? preset, value: match ? String(match[1]) : ""};
  }));
  const [rows, setRows] = useState(() => Object.entries(profile?.fields ?? {})
    .filter(([name]) => !standard.some(entry => entry.name === name))
    .map(([name,value],i) => ({id:String(i),name,value:String(value)})));
  const a = useOrderAction();
  function save() {
    const fields = Object.create(null) as Record<string, number>;
    const names = new Set<string>();
    for (const row of [...standard.filter(row => row.value !== ""), ...rows]) {
      const name = row.name.trim(), value = Number(row.value);
      if (!name && row.value === "") continue;
      if (!name || names.has(fieldKey(name)) || !Number.isFinite(value) || value < .01 || value > 1000) {
        a.setError("Use a unique name and a value between 0.01 and 1,000 for every measurement.");return;
      }
      names.add(fieldKey(name));
      fields[name] = value;
    }
    if (!label.trim() || !names.size || names.size > 40) { a.setError("Add a profile name and 1 to 40 measurements."); return; }
    const details = { label: label.trim(), unit, fields, notes };
    if ("onDraft" in props) { props.onDraft(details); return; }
    void a.run({}, async () => {
      const id = await platform("crm_save_measurement", {
        shop: props.shop, target: props.customer, profile: props.profile?.id ?? null, expected: props.profile?.version ?? null,
        details,
      });
      if (typeof id !== "string") throw new Error("Measurement save could not be confirmed.");
      props.onSaved({ id, version: (props.profile?.version ?? 0) + 1 }, details.label);
    }, "Measurements saved.");
  }
  return <fieldset className="owner-crm-editor form-panel">
    <legend>{profile ? "Edit measurements" : "New measurement profile"}</legend>
    <div className="form-pair">
      <label>Profile name<input value={label} maxLength={100} placeholder="Meera · blouse" onChange={e => setLabel(e.target.value)} /></label>
      <label>Units<select value={unit} onChange={e => setUnit(e.target.value === "in" ? "in" : "cm")}>
        <option value="cm">Centimetres</option><option value="in">Inches</option>
      </select></label>
    </div>
    <p className="owner-muted">Fill in the measurements you need. Leave the others blank.</p>
    <div className="owner-crm-presets">
      {presets.map((name,index) => <label key={name}>{name}
        <input type="number" inputMode="decimal" min=".01" max="1000" step="any" value={standard[index].value}
          onChange={e => setStandard(standard.map((row,i) => i === index ? {...row,value:e.target.value} : row))} />
      </label>)}
    </div>
    {rows.map((row, index) => <div className="owner-crm-measure-row" key={row.id}>
      <label>Measurement {index + 1}<input value={row.name} placeholder="Chest" maxLength={60}
        onChange={e => setRows(rows.map(v => v.id === row.id ? { ...v, name: e.target.value } : v))} /></label>
      <label>Value<input type="number" inputMode="decimal" min=".01" max="1000" step="any" value={row.value}
        onChange={e => setRows(rows.map(v => v.id === row.id ? { ...v, value: e.target.value } : v))} /></label>
      <button className="text-link" type="button" aria-label={"Remove measurement " + (index + 1)}
        onClick={() => setRows(rows.filter(v => v.id !== row.id))}>Remove</button>
    </div>)}
    <button type="button" className="button secondary" disabled={rows.length >= 40}
      onClick={() => setRows([...rows,{ id: crypto.randomUUID(),name:"",value:"" }])}>Add custom measurement</button>
    <label>Measurement notes<textarea rows={2} maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
    <div className="inline-actions">
      <button type="button" className="button primary" disabled={a.busy} onClick={save}>{"onDraft" in props ? "Use these measurements" : "Save measurements"}</button>
      <button type="button" className="text-link" disabled={a.busy} onClick={props.onCancel}>Cancel</button>
    </div>
    <ResultMessage {...a} />
  </fieldset>;
}

export type OrderMeasurementChoice =
  | {id:string; label:string; version:number}
  | {id:string; label:string; draft:MeasurementDraft};

type PickerProps = {
  shop: string; customer?: string; choices: OrderMeasurementChoice[];
  onChange: (choices: OrderMeasurementChoice[]) => void; onEditing: (editing: boolean) => void;
};

export function OrderMeasurements(props: PickerProps) {
  return props.customer
    ? <SavedOrderMeasurements {...props} customer={props.customer} />
    : <MeasurementPicker {...props} profiles={[]} />;
}

function SavedOrderMeasurements(props: PickerProps & {customer:string}) {
  const r = usePlatformRead("crm_read", {shop:props.shop, view_name:"profile", target:props.customer}, crmProfile);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <OwnerLoading label="Loading measurements…" />;
  return <MeasurementPicker {...props} profiles={r.data.measurements} refresh={r.refresh} />;
}

function MeasurementPicker({shop,customer,choices,onChange,onEditing,profiles,refresh}: PickerProps & {
  profiles: Measurement[]; refresh?: () => void;
}) {
  const [editor, setEditor] = useState<"new" | OrderMeasurementChoice | null>(null);
  const [saved, setSaved] = useState(false);
  const available = profiles.filter(profile => !choices.some(choice => choice.id === profile.id));
  const full = choices.length >= maxOrderMeasurements;
  function edit(next: typeof editor) {
    setEditor(next);
    setSaved(false);
    onEditing(next !== null);
  }
  const selected = editor && editor !== "new" ? editor : null;
  const profile = selected && "version" in selected ? profiles.find(item => item.id === selected.id) : null;
  function replace(choice: OrderMeasurementChoice) {
    onChange(selected ? choices.map(item => item.id === selected.id ? choice : item) : [...choices,choice]);
    edit(null);
  }

  return <section className="panel form-panel">
    <h2>Tailoring measurements <small>(optional)</small></h2>
    <p className="owner-muted">Add measurements for each garment. The order keeps a copy of every selected version.</p>
    {choices.length > 0 && <ul className="owner-deliveries owner-crm-order-selections" aria-label="Measurements for this order">
      {choices.map(choice => <li key={choice.id}>
        <div><strong>{choice.label}</strong><small>{"draft" in choice ? "Saved when you create the order" : "Version " + choice.version}</small></div>
        <div className="inline-actions">
          <button type="button" className="text-link" aria-label={"Edit measurements for " + choice.label}
            disabled={editor !== null || ("version" in choice && !profiles.some(item => item.id === choice.id))}
            onClick={() => edit(choice)}>Edit</button>
          <button type="button" className="text-link" aria-label={"Remove measurements for " + choice.label}
            disabled={editor !== null} onClick={() => onChange(choices.filter(item => item.id !== choice.id))}>Remove</button>
        </div>
      </li>)}
    </ul>}
    {saved && <p className="confirmation" role="status">Measurements saved and selected.</p>}
    {editor ? profile && customer
      ? <MeasurementEditor key={profile.id} shop={shop} customer={customer} profile={profile}
          onCancel={() => edit(null)} onSaved={(next,label) => {replace({...next,label});setSaved(true);refresh?.();}} />
      : <MeasurementEditor key={selected?.id ?? "new"} draft={selected && "draft" in selected ? selected.draft : undefined}
          onCancel={() => edit(null)} onDraft={draft => replace({id:selected?.id ?? crypto.randomUUID(),label:draft.label,draft})} />
      : <>
        {available.length > 0 && <label>Add saved measurement profile
          <select value="" disabled={full} onChange={event => {
            const item = available.find(profile => profile.id === event.target.value);
            if (!item || full) return;
            setSaved(false);
            onChange([...choices,{id:item.id,version:item.version,label:item.label}]);
          }}>
            <option value="">Choose a profile</option>
            {available.map(item => <option key={item.id} value={item.id}>{item.label} · {item.unit}</option>)}
          </select>
        </label>}
        <div className="inline-actions">
          <button type="button" className="button secondary" disabled={full} onClick={() => edit("new")}>Add measurement profile</button>
          {full && <small className="owner-muted">Limit of {maxOrderMeasurements} profiles reached.</small>}
        </div>
      </>}
  </section>;
}

export function OrderMeasurementSnapshot({ shop, order }: { shop: string; order: string }) {
  const r = usePlatformRead("crm_read", { shop, view_name: "snapshots", target: order }, crmSnapshots);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data?.length) return null;
  return <section className="panel stack"><h2>Order measurements</h2>
    {r.data.map(value => <article key={value.profile_id} className="owner-crm-measurement">
      <h3>{value.label} · Version {value.version}</h3><MeasurementValues value={value} />
    </article>)}
  </section>;
}

export function CustomerMeasurements({ shop, customer, profiles, archived, refresh }: {
  shop: string; customer: string; profiles: Measurement[]; archived: boolean; refresh: () => void;
}) {
  const [editor, setEditor] = useState<"new" | Measurement | null>(null);
  const [saved, setSaved] = useState(false);
  return <section className="panel stack">
    <div className="owner-section-heading"><h2>Measurement profiles</h2>
      {!archived && !editor && <button className="button secondary" onClick={() => {setEditor("new");setSaved(false);}}>Add measurement profile</button>}
    </div>
    {saved && <p className="confirmation" role="status">Measurements saved.</p>}
    {!profiles.length && !editor && <OwnerEmpty>Add a profile for a garment or person to reuse measurements later.</OwnerEmpty>}
    {editor && <MeasurementEditor key={editor === "new" ? "new" : editor.id}
      shop={shop} customer={customer} profile={editor === "new" ? undefined : editor}
      onSaved={() => {setEditor(null);setSaved(true);refresh();}} onCancel={() => setEditor(null)} />}
    {profiles.map(item => <article className="owner-crm-measurement" key={item.id}>
      <div className="owner-section-heading"><h3>{item.label}</h3>
        {!archived && !editor && <button className="text-link" onClick={() => {setEditor(item);setSaved(false);}}>Edit measurements</button>}
      </div>
      <MeasurementValues value={item} />
      {item.history.length > 1 && <details><summary>Measurement history</summary>
        {item.history.map(past => <div className="order-log" key={past.version}>
          <strong>{past.label} · Version {past.version}</strong><MeasurementValues value={past} />
        </div>)}
      </details>}
    </article>)}
  </section>;
}
