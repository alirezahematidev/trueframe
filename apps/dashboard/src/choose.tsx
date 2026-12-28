import { useEffect, useState } from 'react';

import { go, href, post, useAction, type Route } from './api.ts';
import { Opener } from './controls.tsx';
import { pickFolder } from './folders.tsx';
import { Icon } from './icons.tsx';
import { toast } from './overlay.tsx';
import { useOverview, useProject } from './overview-data.ts';
import { remove, RemoveButton } from './remove.tsx';
import { Problem, shortPath } from './ui.tsx';

interface Chosen {
  project: { root: string };
  /** Whether settings from before came along. */
  imported: boolean;
  /** The file PixelForge was just added to, for Claude Code. */
  claude: string | null;
  agentsError: string | null;
}

/** The one place where a project is chosen. Everything else works in it, and all of its data is kept there. */
export function ChooseProject({ route }: { route: Route }) {
  const { data, reload } = useOverview();
  const act = useAction();
  const [chosen, setChosen] = useState<string>();
  const now = data?.project;
  // Whoever came here on purpose sees what was found. Anyone else gets the page they asked for.
  const asked = route.page === 'project';
  useEffect(() => {
    if (chosen && now?.root === chosen && asked) go('project');
  }, [chosen, now?.root, asked]);
  const choose = (path: string) =>
    void act.run(async () => {
      const r = await post<Chosen>('/api/project', { path });
      if (r.imported) toast('Opened with the settings you used before');
      if (r.claude) toast('PixelForge was added to its .mcp.json, for Claude Code');
      if (r.agentsError) toast(`Agents were not connected: ${r.agentsError}`, 'bad');
      setChosen(r.project.root);
      reload();
    });
  const others = data?.projects.filter((p) => p.root !== now?.root) ?? [];
  return (
    <div className="page">
      <div className="empty big start">
        <Icon name="project" size={24} />
        <h1>{now ? 'Change project' : 'Choose your project'}</h1>
        <p>
          PixelForge works in one project at a time. Its designs, comparisons and settings are kept in a{' '}
          <code>.pixelforge</code> folder inside it.
        </p>
        <Opener
          start=""
          check={(v) => (v.trim() ? undefined : 'Enter the folder of your project')}
          onOpen={choose}
          busy={act.busy}
          button="Open"
          browse={(at) => pickFolder({ at })}
          label="Project folder"
          icon="project"
          placeholder="/path/to/project"
          options={others.map((p) => ({ value: p.root, label: p.name ?? shortPath(p.root), detail: p.root }))}
        />
        <Problem error={act.error} />
        {(others.length > 0 || now) && (
          <ul className="list" aria-label="Projects">
            {now && (
              <li className="row">
                <a className="cover" href={href('project')} data-tip={now.root}>
                  {now.name ?? shortPath(now.root)}
                </a>
                <span className="soft">open now</span>
                <RemoveButton
                  tip="Delete this project"
                  onClick={() => remove({ kind: 'project', id: now.root, name: now.name ?? shortPath(now.root) })}
                />
              </li>
            )}
            {others.slice(0, 6).map((p) => (
              <li className="row" key={p.root}>
                <button
                  type="button"
                  className="cover"
                  data-tip={p.root}
                  disabled={act.busy}
                  onClick={() => choose(p.root)}
                >
                  {p.name ?? shortPath(p.root)}
                </button>
                <span className="soft">{p.framework ?? 'unknown framework'}</span>
                <RemoveButton
                  tip="Delete this project"
                  onClick={() => remove({ kind: 'project', id: p.root, name: p.name ?? shortPath(p.root) })}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Says where something will happen, instead of asking for it again. */
export function InProject() {
  const { root, name } = useProject();
  return (
    <>
      <a href={href('project')} data-tip={root}>
        <Icon name="project" size={14} />
        <span className="cut">{name ?? shortPath(root)}</span>
      </a>
      <a href={href('project', 'choose')}>Change project</a>
    </>
  );
}
