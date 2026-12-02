import { create } from 'zustand';
import type { GamePreset } from '../types';

export type LlmProvider = 'anthropic' | 'ollama' | 'none';

export interface AppSettings {
  llmProvider: LlmProvider;
  anthropicKey: string;
  anthropicModel: string;
  ollamaUrl: string;
  ollamaModel: string;
  whisperModel: string;
  captionLanguage: string; // '' = auto
  defaultGame: GamePreset;
  channelName: string;
  channelStyle: string; // free text, e.g. "hype, funny, Hinglish"
  analysisFps: number;
}

const DEFAULTS: AppSettings = {
  llmProvider: 'none',
  anthropicKey: '',
  anthropicModel: 'claude-opus-5-5',
  ollamaUrl: 'http://localhost:11434',
  ollamaModel: 'llama3.1',
  whisperModel: 'Xenova/whisper-base.en',
  captionLanguage: '',
  defaultGame: 'valorant',
  channelName: '',
  channelStyle: 'Hype, energetic gaming content',
  analysisFps: 4,
};

const KEY = 'clutchcut.settings';

function load(): AppSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export const useSettings = create<AppSettings & { update: (p: Partial<AppSettings>) => void }>((set, get) => ({
  ...load(),
  update: (p) => {
    set(p);
    const { update: _u, ...rest } = { ...get(), ...p };
    try {
      localStorage.setItem(KEY, JSON.stringify(rest));
    } catch {
      /* storage unavailable */
    }
  },
}));
