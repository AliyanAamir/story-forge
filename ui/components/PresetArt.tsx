import React from 'react';
import {Icon} from './Icon';
import {LibraryItem} from '../api';

// Cover art for library entries without a picture: the category's icon on its own colour field.
const ART: Record<string, {icon: Parameters<typeof Icon>[0]['name']; a: string; b: string}> = {
  'product-ui': {icon: 'monitor', a: '#4c6ef5', b: '#15aabf'},
  phone: {icon: 'phone', a: '#7950f2', b: '#e64980'},
  charts: {icon: 'chart', a: '#12b886', b: '#4c6ef5'},
  diagrams: {icon: 'diagram', a: '#228be6', b: '#7950f2'},
  'kinetic-type': {icon: 'type', a: '#f76707', b: '#e64980'},
  shapes: {icon: 'shapes', a: '#fab005', b: '#f76707'},
  particles: {icon: 'particles', a: '#be4bdb', b: '#4c6ef5'},
  characters: {icon: 'smile', a: '#fd7e14', b: '#fab005'},
  photos: {icon: 'image', a: '#0ca678', b: '#1098ad'},
  music: {icon: 'music', a: '#e64980', b: '#7950f2'},
  code: {icon: 'code', a: '#37b24d', b: '#0b7285'},
  reference: {icon: 'sparkles', a: '#f59f00', b: '#e8590c'},
};
const FALLBACK = {icon: 'layers' as const, a: '#495057', b: '#212529'};

export function PresetArt({item, size = 26}: {item: LibraryItem; size?: number}) {
  const art = ART[item.categories[0]] ?? (item.kind === 'skill' ? {...FALLBACK, icon: 'type' as const} : FALLBACK);
  const second = ART[item.categories[1]];
  return (
    <div className="preset-art" style={{['--a' as any]: art.a, ['--b' as any]: art.b}}>
      <span className="pa-ring" />
      <span className="pa-ico"><Icon name={art.icon} size={size} /></span>
      {second && <span className="pa-sub"><Icon name={second.icon} size={Math.round(size * 0.5)} /></span>}
      <span className="pa-cat">{(item.categories[0] ?? item.kind).replace('-', ' ')}</span>
    </div>
  );
}
