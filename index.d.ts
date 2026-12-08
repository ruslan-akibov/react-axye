/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-object-type */
import * as React from 'react';

type Primitive = string | number | boolean | symbol | bigint | null | undefined | void;
type Writable<T> = { -readonly [K in keyof T]: T[K] };
type Flatten<T> = { [K in keyof T]: T[K] };
type AxyeConstructor<T> = new (...args: any[]) => T;
type AxyeProps<P> = P & { children?: React.ReactNode };
type AxyeState<S, T> = keyof S extends never ? T : S;
type AsyncKeys<T> = { [K in keyof T]: T[K] extends (...args: any[]) => Promise<unknown> ? K : never }[keyof T];

interface MethodDecoratorContext {
  readonly kind: 'method';
  readonly name: string | symbol;
}

export function track<A extends unknown[], R>(
  originalMethod: (...args: A) => Promise<R>,
  context: MethodDecoratorContext,
): (...args: A) => Promise<R>;

export function track<A extends unknown[], R>(
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<(...args: A) => Promise<R>>,
): TypedPropertyDescriptor<(...args: A) => Promise<R>> | void;

type TrackedProperties<T> = { isLoading?: boolean }
  & { [K in AsyncKeys<T> as `${K & string}Loading`]?: boolean }
  & { [K in AsyncKeys<T> as `${K & string}Error`]?: Error | null };

export class Axye<P = {}, S = {}, I = any> extends React.Component<AxyeProps<P>, S, I> {
  setState<K extends keyof AxyeState<S, this['state']>>(
    state:
      | ((
          draft: Writable<AxyeState<S, this['state']>>,
          props: Readonly<AxyeProps<P>>
        ) => Pick<AxyeState<S, this['state']>, K> | AxyeState<S, this['state']> | Primitive)
      | Pick<AxyeState<S, this['state']>, K> | AxyeState<S, this['state']> | null,
    callback?: () => void
  ): void;

  static get Context(): React.Context<unknown>;
  static createGlobal(props?: unknown): unknown;
  _subscribe(listener: () => void): () => void;
}

type ExtractState<T extends Axye> = T extends Axye<any, infer S, any> ? AxyeState<S, T['state']> : never;
type StoreWithTrack<T extends Axye> = Flatten<T & { state: Readonly<ExtractState<T>> & TrackedProperties<T> }>;

declare function useAxye<T extends Axye>(StoreClass: AxyeConstructor<T>): StoreWithTrack<T>;
declare function useAxye<T extends Axye, R>(StoreClass: AxyeConstructor<T>, selector: (store: StoreWithTrack<T>) => R): R;

export { useAxye };
export default useAxye;
