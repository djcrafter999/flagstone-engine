import { type ClientModule, defineClient, hash01 } from '@flagstone-engine/client';
import {
  type AudioClientApi,
  audioModule,
  cueTarget,
  MapMusicSchema,
  PlaySound,
  placeSound,
  type SoundDef,
  type Volumes,
} from './shared.ts';

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    audio: AudioClientApi;
  }
}

/** A group of sounds with its own volume. */
export type AudioChannel = 'effects' | 'music' | 'ambient';

/** A playing sound. */
export interface AudioVoice {
  setGain(gain: number, rampMs: number): void;
  /** Fades out, then stops. */
  stop(fadeMs: number): void;
  readonly ended: boolean;
}

/** What the module needs from the browser's audio (Web Audio); tests give a fake. */
export interface AudioBackend {
  /** True once the browser allows sound (after a click or key). */
  readonly unlocked: boolean;
  /** Called on the first click or key press. */
  unlock(): void;
  /** Starts a sound now (null if it cannot: locked, not loaded). */
  play(
    url: string,
    options: { channel: AudioChannel; gain: number; pan: number; rate: number; loop: boolean },
  ): AudioVoice | null;
  /** Sets the master volume (`master`) or a channel's, 0..1. */
  setVolume(channel: AudioChannel | 'master', value: number): void;
  /** Loads files ahead of time. */
  preload(urls: readonly string[]): void;
}

const STORAGE_KEY = 'flagstone.audio';

/** Web Audio: a master gain, a gain per channel, and per voice a gain and a stereo panner. */
export function webAudioBackend(): AudioBackend {
  let context: AudioContext | null = null;
  const master: { node: GainNode | null } = { node: null };
  const channels = new Map<string, GainNode>();
  const volumes = new Map<string, number>();
  const buffers = new Map<string, AudioBuffer | Promise<AudioBuffer | null>>();
  const load = (url: string): void => {
    if (context === null || buffers.has(url)) return;
    const ctx = context;
    buffers.set(
      url,
      fetch(url)
        .then((r) => r.arrayBuffer())
        .then((data) => ctx.decodeAudioData(data))
        .then((buffer) => {
          buffers.set(url, buffer);
          return buffer;
        })
        .catch(() => null),
    );
  };
  const pending: string[] = [];
  const gainOf = (channel: string): GainNode | null => {
    if (context === null || master.node === null) return null;
    let node = channels.get(channel);
    if (node === undefined) {
      node = context.createGain();
      node.gain.value = volumes.get(channel) ?? 1;
      node.connect(master.node);
      channels.set(channel, node);
    }
    return node;
  };
  return {
    get unlocked() {
      return context !== null && context.state === 'running';
    },
    unlock() {
      if (typeof AudioContext === 'undefined') return;
      if (context === null) {
        context = new AudioContext();
        master.node = context.createGain();
        master.node.gain.value = volumes.get('master') ?? 1;
        master.node.connect(context.destination);
        for (const url of pending.splice(0)) load(url);
      }
      void context.resume();
    },
    play(url, o) {
      const buffer = buffers.get(url);
      const out = gainOf(o.channel);
      if (context === null || out === null || !(buffer instanceof AudioBuffer)) {
        load(url);
        return null;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = o.loop;
      source.playbackRate.value = o.rate;
      const gain = context.createGain();
      gain.gain.value = o.gain;
      const pan = context.createStereoPanner();
      pan.pan.value = o.pan;
      source.connect(gain).connect(pan).connect(out);
      let ended = false;
      source.addEventListener('ended', () => {
        ended = true;
      });
      source.start();
      const ctx = context;
      return {
        setGain(value, rampMs) {
          gain.gain.cancelScheduledValues(ctx.currentTime);
          gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
          gain.gain.linearRampToValueAtTime(value, ctx.currentTime + rampMs / 1000);
        },
        stop(fadeMs) {
          this.setGain(0, fadeMs);
          source.stop(ctx.currentTime + fadeMs / 1000 + 0.05);
        },
        get ended() {
          return ended;
        },
      };
    },
    setVolume(channel, value) {
      volumes.set(channel, value);
      if (channel === 'master') {
        if (master.node !== null) master.node.gain.value = value;
      } else {
        const node = gainOf(channel);
        if (node !== null) node.gain.value = value;
      }
    },
    preload(urls) {
      if (context === null) pending.push(...urls);
      else for (const url of urls) load(url);
    },
  };
}

interface Loop {
  readonly id: string;
  readonly volume: number;
  voice: AudioVoice | null;
}

/** The audio client part with a given backend (tests pass a fake; the default is Web Audio). */
export function createAudio(backend: () => AudioBackend): ClientModule<typeof audioModule, AudioClientApi> {
  return defineClient(audioModule, (ctx): AudioClientApi => {
    const { config } = ctx;
    const sounds = ctx.content('sounds');
    const out = backend();
    const voices: AudioVoice[] = [];
    let played = 0;

    const stored = ((): Partial<Volumes> => {
      try {
        const text = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
        return text === null ? {} : (JSON.parse(text) as Partial<Volumes>);
      } catch {
        return {};
      }
    })();
    const volumes: Volumes = {
      volume: stored.volume ?? config.volume,
      music: stored.music ?? config.musicVolume,
      effects: stored.effects ?? config.effectsVolume,
      ambient: stored.ambient ?? config.ambientVolume,
    };
    const apply = (): void => {
      out.setVolume('master', volumes.volume);
      out.setVolume('music', volumes.music);
      out.setVolume('effects', volumes.effects);
      out.setVolume('ambient', volumes.ambient);
    };
    apply();

    const urlOf = (def: SoundDef): string | undefined => {
      const files = def.files ?? (def.file === undefined ? [] : [def.file]);
      return files[Math.floor(hash01(played, 17) * files.length)] ?? files[0];
    };

    const listener = (): { x: number; y: number; floor: number } | undefined => {
      const self = ctx.self();
      return self === null ? undefined : ctx.where(self);
    };

    const play = (id: string, at?: number | { x: number; y: number; floor: number }): void => {
      const def = sounds.get(id);
      if (def === undefined || !out.unlocked) return;
      for (let i = voices.length - 1; i >= 0; i--) if (voices[i]?.ended === true) voices.splice(i, 1);
      if (voices.length >= config.maxVoices) return;
      let gain = def.volume;
      let pan = 0;
      if (def.positional && at !== undefined) {
        const source = typeof at === 'number' ? ctx.where(at) : at;
        // Out of view: nobody knows how far away it is, so it is not heard.
        if (source === undefined) return;
        const ear = listener();
        if (ear !== undefined) {
          const placed = placeSound(source, ear, def.range);
          gain *= placed.gain;
          pan = placed.pan;
        }
      }
      if (gain <= 0.001) return;
      played++;
      const url = urlOf(def);
      if (url === undefined) return;
      const rate = 1 + def.pitchSpread * (hash01(played, 31) * 2 - 1);
      const voice = out.play(url, { channel: def.channel, gain, pan, rate, loop: false });
      if (voice !== null) voices.push(voice);
    };

    // Loops: the map's music and named loops (weather), cross-faded.
    const loops = new Map<string, Loop>();
    const startLoop = (loop: Loop): void => {
      const def = sounds.get(loop.id);
      const url = def === undefined ? undefined : urlOf(def);
      if (def === undefined || url === undefined || loop.voice !== null || !out.unlocked) return;
      loop.voice = out.play(url, {
        channel: loop.id === 'music' ? 'music' : def.channel,
        gain: 0,
        pan: 0,
        rate: 1,
        loop: true,
      });
      loop.voice?.setGain(def.volume * loop.volume, config.crossfadeMs);
    };
    const setLoop = (name: string, id: string | null, volume = 1): void => {
      const old = loops.get(name);
      if (old?.id === id) return;
      old?.voice?.stop(config.crossfadeMs);
      loops.delete(name);
      if (id === null || !sounds.has(id)) return;
      const loop: Loop = { id, volume, voice: null };
      loops.set(name, loop);
      startLoop(loop);
    };

    ctx.onMapEnter((map) => {
      const parsed = MapMusicSchema.safeParse(map.properties['music']);
      if (!parsed.success) setLoop('music', null);
      else if (typeof parsed.data === 'string') setLoop('music', parsed.data);
      else setLoop('music', parsed.data.sound, parsed.data.volume);
    });

    ctx.on(PlaySound, (e) => play(e.id, e.at ?? undefined));
    const cues = [...sounds].flatMap(([id, def]) => def.on.map((cue) => ({ id, cue })));
    if (cues.length > 0)
      ctx.onAnyEvent((name, data) => {
        for (const { id, cue } of cues) {
          if (cue.event !== name) continue;
          const at = cueTarget(cue, data);
          if (at !== undefined) play(id, at);
        }
      });

    // Browsers allow sound only after the player does something.
    const unlock = (): void => {
      if (out.unlocked) return;
      out.unlock();
      apply();
      out.preload([...sounds.values()].flatMap((d) => d.files ?? (d.file === undefined ? [] : [d.file])));
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', unlock);
      window.addEventListener('keydown', unlock);
    }
    // Loops wanted before unlocking (or before their file loaded) start as soon as they can.
    ctx.onFrame(() => {
      if (out.unlocked) for (const loop of loops.values()) startLoop(loop);
    });

    const setVolume = (kind: keyof Volumes, value: number): void => {
      volumes[kind] = Math.max(0, Math.min(1, value));
      apply();
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(volumes));
      } catch {
        // Storage may be off (private mode); the change still holds for this page.
      }
    };

    ctx.panel({
      id: 'audio:settings',
      title: 'Sound',
      key: 'KeyO',
      position: 'top-right',
      mount: (el) => {
        const labels: [keyof Volumes, string][] = [
          ['volume', 'Volume'],
          ['music', 'Music'],
          ['effects', 'Effects'],
          ['ambient', 'Ambient'],
        ];
        for (const [kind, text] of labels) {
          const row = document.createElement('label');
          row.className = 'tw-audio-row';
          row.textContent = `${text} `;
          const input = document.createElement('input');
          input.type = 'range';
          input.min = '0';
          input.max = '100';
          input.value = String(Math.round(volumes[kind] * 100));
          input.dataset['volume'] = kind;
          input.addEventListener('input', () => setVolume(kind, Number(input.value) / 100));
          row.append(input);
          el.append(row);
        }
        return undefined;
      },
    });

    return {
      play,
      loop: (name, id) => setLoop(`loop:${name}`, id),
      volumes: () => ({ ...volumes }),
      setVolume,
      unlocked: () => out.unlocked,
    };
  });
}

/** The audio module's browser part, playing through Web Audio. */
export const audio = createAudio(webAudioBackend);
