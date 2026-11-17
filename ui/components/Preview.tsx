import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {Agent, modelLabel, Project} from '../api';
import {Avatar} from './Avatar';

export type PreviewHandle = {seek: (f: number) => void; toggle: () => void; refresh: () => void};

// The preview is the project's own Remotion Player, served by the project's Vite server inside an iframe.
export const Preview = forwardRef<PreviewHandle, {url: string; project: Project; agents: Agent[]; onFrame: (f: number) => void; onPlaying: (p: boolean) => void}>(
  ({url, project, agents, onFrame, onPlaying}, ref) => {
    const frameRef = useRef<HTMLIFrameElement>(null);
    const [key, setKey] = useState(0);
    const latest = useRef(project);
    latest.current = project;
    const post = (msg: object) => frameRef.current?.contentWindow?.postMessage({source: 'vs-app', ...msg}, '*');

    useImperativeHandle(ref, () => ({
      seek: (frame) => post({type: 'seek', frame}),
      toggle: () => post({type: 'toggle'}),
      // new scene files need a fresh module graph; HMR covers edits to existing ones
      refresh: () => setKey((k) => k + 1),
    }));

    useEffect(() => {
      const onMsg = (e: MessageEvent) => {
        const m = e.data;
        if (m?.source !== 'vs-preview' || e.source !== frameRef.current?.contentWindow) return;
        if (m.type === 'ready') post({type: 'project', project: latest.current});
        if (m.type === 'frame') onFrame(m.frame);
        if (m.type === 'playing') onPlaying(m.playing);
      };
      window.addEventListener('message', onMsg);
      return () => window.removeEventListener('message', onMsg);
    }, [onFrame, onPlaying]);

    useEffect(() => {
      post({type: 'project', project});
    }, [project]);

    return (
      <div className="stage">
        <div className="canvas" style={{['--ar' as any]: project.width / project.height}}>
          <iframe key={key} ref={frameRef} src={url} title="Preview" />
          {!project.clips.length && (
            <div className="empty-stage">
              <h2>Start with a prompt or drop in footage</h2>
              <p>Describe a video on the right and agents will plan and build it, or import clips from the Media tab and edit them on the timeline.</p>
            </div>
          )}
        </div>
      </div>
    );
  },
);

export const Cursor = ({color}: {color: string}) => (
  <svg width="18" height="22" viewBox="0 0 18 22" className="cursor-svg">
    <path d="M1 1 L1 17 L5.5 13 L8.5 20.5 L11.5 19.2 L8.6 12 L15 12 Z" fill={color} stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
  </svg>
);
