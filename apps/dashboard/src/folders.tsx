import type { Listing } from '@pixelforge/api/folders';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { get, put, useAction, useLoad } from './api.ts';
import { Button, TextField } from './controls.tsx';
import { Icon } from './icons.tsx';
import { Dialog, signal, toast } from './overlay.tsx';
import { Empty, Loading, Notice, Problem } from './ui.tsx';

interface Settings {
  settings: { projectRoots: string[] };
}
/** Adds a folder to those PixelForge may use. Only ever called when someone pressed a button that says so. */
export async function allowFolder(path: string): Promise<void> {
  const { settings } = await get<Settings>('/api/settings');
  await put('/api/settings', { projectRoots: [...new Set([...settings.projectRoots, path])] });
  toast('Folder allowed. You can change this in the settings.');
}

interface Ask {
  /** Where to start. */
  at: string;
  /** The folder will be used at once, so it must be one PixelForge may use. */
  use?: boolean;
  answer: (path: string | null) => void;
}
const asked = signal<Ask | null>(null);
/** Lets someone point at a folder of this computer. A web page only ever learns the name of what is chosen in the system's own
 * window, never its path, so PixelForge lists the folders itself. */
export const pickFolder = (q: Omit<Ask, 'answer'>): Promise<string | null> =>
  new Promise((r) => {
    asked.get()?.answer(null);
    asked.set({
      ...q,
      answer: (path) => {
        asked.set(null);
        r(path);
      },
    });
  });
export function Folders() {
  const q = asked.use();
  return q && <Picker {...q} />;
}

let last = '';
function Picker({ at: start, use = false, answer }: Ask) {
  const [at, setAt] = useState({ path: start.trim() || last, near: true });
  // What is being typed, until it is opened or another folder is.
  const [typed, setTyped] = useState<string | null>(null);
  const { data, error, loading } = useLoad(
    `${at.near} ${at.path}`,
    () => get<Listing>(`/api/folders?path=${encodeURIComponent(at.path)}${at.near ? '&near' : ''}`),
    true,
  );
  const act = useAction();
  const list = useRef<HTMLUListElement>(null);
  const here = data?.path;
  useEffect(() => {
    if (here) last = here;
    list.current?.scrollTo(0, 0);
  }, [here]);
  const open = (path: string) => {
    setTyped(null);
    setAt({ path, near: false });
    // The row that was pressed goes away, so the keyboard stays with the list.
    list.current?.focus();
  };
  const go = () => {
    if (typed !== null && typed.trim() !== here) setAt({ path: typed, near: false });
  };
  const keys = (e: KeyboardEvent) => {
    const rows = [...list.current!.querySelectorAll('button')];
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    let to: number | undefined;
    if (e.key === 'ArrowDown') to = Math.min(i + 1, rows.length - 1);
    else if (e.key === 'ArrowUp') to = Math.max(i - 1, 0);
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = rows.length - 1;
    else if (e.key === 'Backspace' || e.key === 'ArrowLeft') {
      if (data?.parent) open(data.parent);
    } else if (e.key === 'ArrowRight' && i >= 0) rows[i]!.click();
    else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // A letter goes to the next folder that starts with it.
      const starts = (b: HTMLElement) => b.textContent.toLowerCase().startsWith(e.key.toLowerCase());
      const next = rows.findIndex((b, n) => n > i && starts(b));
      to = next < 0 ? rows.findIndex(starts) : next;
    } else return;
    e.preventDefault();
    if (to !== undefined) rows[to]?.focus();
  };
  // Whoever really wants this can still set it where PixelForge is started.
  const tooWide = !!data?.wide && !(use && data.allowed);
  const refused = use && data && !data.allowed;
  const waiting = loading || !!error || (typed !== null && typed.trim() !== here && typed !== at.path);
  const choose = () =>
    void act.run(async () => {
      if (refused) await allowFolder(data.path);
      answer(data!.path);
    });
  return (
    <Dialog
      title="Choose a folder"
      className="folders"
      onClose={() => answer(null)}
      actions={
        <>
          <Button onClick={() => answer(null)}>Cancel</Button>
          <Button
            kind={use && !data?.project ? undefined : 'primary'}
            busy={act.busy}
            disabled={!data || waiting || tooWide}
            onClick={choose}
          >
            <span className="cut">{`${refused ? 'Allow and choose' : 'Choose'} ${data?.name ?? ''}`}</span>
          </Button>
        </>
      }
    >
      <div
        className="where"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) go();
        }}
      >
        <Button icon="up" tip="Folder above" disabled={!data?.parent} onClick={() => open(data!.parent!)} />
        <TextField
          label="Path"
          hideLabel
          mono
          value={typed ?? here ?? at.path}
          placeholder="/path/to/project"
          onChange={setTyped}
          onEnter={go}
          error={error?.message}
        />
      </div>
      {error?.hint && <p className="field-hint">{error.hint}</p>}
      {!!data?.places.length && (
        <div className="places">
          {data.places.map((p) => (
            <button
              type="button"
              key={p.path}
              aria-current={p.path === here || undefined}
              data-tip={p.path}
              onClick={() => open(p.path)}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
      {data ? (
        // Only moves the focus between the buttons inside.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <ul
          ref={list}
          tabIndex={-1}
          data-first=""
          aria-label={`Folders in ${data.name}`}
          className={loading ? 'stale' : ''}
          onKeyDown={keys}
        >
          {data.folders.map((f) => (
            <li key={f.path}>
              <button type="button" onClick={() => open(f.path)}>
                <Icon name="project" />
                <span className="cut" data-tip={f.name} data-tip-cut="">
                  {f.name}
                </span>
                {f.project && <em>project</em>}
                <Icon name="right" size={14} />
              </button>
            </li>
          ))}
          {!data.folders.length && (
            <li>
              <Empty>{data.project ? 'This is a project without other folders.' : 'No folders in here.'}</Empty>
            </li>
          )}
          {data.total > data.folders.length && (
            <li className="field-hint">
              The first {data.folders.length} of {data.total}. Type the path to open another.
            </li>
          )}
        </ul>
      ) : (
        !error && <Loading rows={6} />
      )}
      {tooWide ? (
        <Notice>Open the folder of your project. This one holds nearly everything on this computer.</Notice>
      ) : (
        refused && (
          <Notice>
            {!data.project && 'There is no package.json here, so this may not be the project itself. '}PixelForge may
            not use this folder yet. Choosing it adds it to the project folders in the settings.
          </Notice>
        )
      )}
      <Problem error={act.error} />
    </Dialog>
  );
}
