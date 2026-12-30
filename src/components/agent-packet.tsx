'use client';

import { useEffect, useState } from 'react';
import type { Session } from '@/lib/session';
import type { RepositoryContext } from '@/lib/agent-packet';
import { Icon } from './icon';

type Preview = { packet: string; repository: RepositoryContext };
export function AgentPacket({ session }: { session: Session }) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const id = session.id;
  useEffect(() => {
    let mounted = true;
    fetch(`/api/sessions/${id}/packet`, { cache: 'no-store' }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      if (mounted) { setPreview(body); setError(''); }
    }).catch(error => { if (mounted) setError(error instanceof Error ? error.message : 'Could not prepare the agent packet.'); });
    return () => { mounted = false; };
  }, [id, session.latestRun?.id, session.latestRun?.status]);
  async function copy() {
    if (!preview) return;
    try { await navigator.clipboard.writeText(preview.packet); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setError('Clipboard unavailable. Download the packet instead.'); }
  }
  function download() {
    if (!preview) return;
    const url = URL.createObjectURL(new Blob([preview.packet], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = `bugreel-${id}.md`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="panel mt-5" id="agent-packet"><div className="panel-heading"><div className="panel-title"><Icon name="arrow" /><h2>Hand off to a coding agent</h2><span className="badge">OPTIONAL</span></div></div><div className="p-5">
    <p className="text-xs leading-6 text-[#a3b1ac]">Give any developer or coding agent the evidence, repository context, and exact test in one Markdown file. Nothing is sent for you.</p>
    <div className="my-4 flex flex-wrap gap-2"><button className="button secondary" data-testid="copy-agent-packet" onClick={copy} disabled={!preview}><Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? 'Copied agent packet' : 'Copy Agent Packet'}</button><button className="button secondary" data-testid="download-agent-packet" onClick={download} disabled={!preview}><Icon name="download" size={14} />Download packet</button></div>
    {preview && <><details className="rounded border border-[#29332d] bg-[#0e1215]"><summary className="cursor-pointer px-4 py-3 text-[11px] text-[#9cb4a5]">Preview the packet <span className="ml-2 text-[9px] text-[#6f8176]">TEXT ONLY · {Math.ceil(new Blob([preview.packet]).size / 1024)} KB</span></summary><pre data-testid="agent-packet" className="max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-[#29332d] p-4 text-[10px] leading-5 text-[#91aa9c]">{preview.packet}</pre></details>
      <p className="mt-3 text-[10px] leading-5 text-[#819087]">Screenshots are not included. Attach them yourself if needed, and check the recorded text before sharing it.</p>
      {preview.repository.dirty && <p className="mt-3 text-[10px] text-amber-200/70">There are local code changes that are not included in the packet.</p>}
    </>}
    {error && <p role="alert" className="mt-4 text-[11px] leading-6 text-[#e6a6b8]">{error}</p>}
  </div></section>;
}
