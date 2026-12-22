// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PLAIN_OBJECT, EMPTY_SCENE, type SceneState } from './model';
import { bonesIn, bonesUnder, carriesMesh, skeletonOf, topmost } from './skeleton';

const object = (name: string, parent: string | null, children: string[] = [], joints?: string[]) => ({ ...PLAIN_OBJECT, name, parent, children, skin: joints ? { name: '', joints } : null });
/** A figure (its mesh, and hips with a chest over a plain group), and a box */
const state: SceneState = {
  ...EMPTY_SCENE,
  roots: ['figure', 'box'],
  objects: {
    figure: object('Figure', null, ['body', 'hips']),
    body: object('Body', 'figure', [], ['hips', 'chest', 'head']),
    hips: object('Hips', 'figure', ['twist']),
    twist: object('Twist', 'hips', ['chest']),
    chest: object('Chest', 'twist', ['head']),
    head: object('Head', 'chest'),
    box: object('Box', null)
  }
};

describe('skeletons', () => {
  it('are shown whole for the mesh, a bone, or the group that holds them, and for nothing else', () => {
    const all = ['hips', 'chest', 'head'];
    expect([['body'], ['head'], ['figure'], ['box', 'chest']].map((ids) => skeletonOf(state, ids))).toEqual([all, all, all, all]);
    expect([skeletonOf(state, ['box']), skeletonOf(state, [])]).toEqual([[], []]);
    expect([...bonesIn(state)]).toEqual(all);
  });

  it('go from a bone to the next past what is between', () => {
    const bones = bonesIn(state);
    expect(['hips', 'chest', 'head'].map((id) => bonesUnder(state, bones, id))).toEqual([['chest'], ['head'], []]);
  });

  it('are moved by the bone that carries the others, for none to move twice', () => {
    expect(topmost(state, ['head', 'box', 'chest'])).toEqual(['box', 'chest']);
    expect(topmost(state, skeletonOf(state, ['body']))).toEqual(['hips']);
  });

  it('are not taken from a mesh that stays', () => {
    expect([['chest'], ['twist'], ['hips', 'box']].map((ids) => carriesMesh(state, ids))).toEqual([true, true, true]);
    expect([['figure'], ['body'], ['body', 'hips'], ['box']].map((ids) => carriesMesh(state, ids))).toEqual([false, false, false, false]);
  });
});
