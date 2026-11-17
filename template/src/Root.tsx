import React from 'react';
import {Composition} from 'remotion';
import * as scenes from '../scenes';
import {Project, projectDuration, SceneContext, Timeline} from './Timeline';
import project from '../project.json';

const lookup = (name: string) => (scenes as Record<string, React.ComponentType>)[name];
const Video: React.FC<{project: Project}> = (props) => (
  <SceneContext.Provider value={lookup}>
    <Timeline project={props.project} />
  </SceneContext.Provider>
);

export const Root: React.FC = () => (
  <Composition
    id="Video"
    component={Video}
    defaultProps={{project: project as unknown as Project}}
    calculateMetadata={({props}) => ({durationInFrames: projectDuration(props.project), fps: props.project.fps, width: props.project.width, height: props.project.height})}
  />
);
