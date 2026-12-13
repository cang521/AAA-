import { AgentActionType, AgentAskPrompt } from './types';
import { loadCharacters } from '../storage';
import { permissionManager } from './PermissionManager';
import { aiCapabilityGuard } from './AiCapabilityGuard';

type AskPromptListener = (prompt: AgentAskPrompt | null) => void;

export interface AskConfirmationParams {
  aiId: string;
  aiName: string;
  actionType: AgentActionType | string;
  actionTitle: string;
  sceneName: string;
  description?: string;
  permissionId?: string;
}

class AskPromptBridge {
  private static instance: AskPromptBridge;
  private listeners: Set<AskPromptListener> = new Set();
  private activePrompt: AgentAskPrompt | null = null;
  private activeResolve: ((res: { allowed: boolean; always?: boolean }) => void) | null = null;
  private queue: Array<{
    params: AskConfirmationParams;
    resolve: (res: { allowed: boolean; always?: boolean }) => void;
  }> = [];

  private constructor() {
    aiCapabilityGuard.registerLifecycleHooks({
      onPauseImmediate: () => {
        this.cancelAllPending();
      },
    });
  }

  public static getInstance(): AskPromptBridge {
    if (!AskPromptBridge.instance) {
      AskPromptBridge.instance = new AskPromptBridge();
    }
    return AskPromptBridge.instance;
  }

  public subscribe(listener: AskPromptListener): () => void {
    this.listeners.add(listener);
    listener(this.activePrompt);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public cancelAllPending(): void {
    const queued = this.queue.splice(0, this.queue.length);
    for (const item of queued) {
      try {
        item.resolve({ allowed: false });
      } catch {
        // ignore
      }
    }
    const activeRes = this.activeResolve;
    this.activeResolve = null;
    if (this.activePrompt) {
      this.activePrompt = null;
      this.notify(null);
    }
    if (activeRes) {
      try {
        activeRes({ allowed: false });
      } catch {
        // ignore
      }
    }
  }

  private notify(prompt: AgentAskPrompt | null) {
    this.listeners.forEach((fn) => {
      try {
        fn(prompt);
      } catch (e) {
        console.error('[AskPromptBridge] Listener error:', e);
      }
    });
  }

  private showNext() {
    if (this.activePrompt || this.queue.length === 0) return;
    if (aiCapabilityGuard.isPaused()) {
      this.cancelAllPending();
      return;
    }
    const nextItem = this.queue.shift()!;
    const { params, resolve } = nextItem;
    const char = loadCharacters().find((c) => c.id === params.aiId);
    const targetPermId = params.permissionId || params.actionType;

    this.activeResolve = resolve;
    const prompt: AgentAskPrompt = {
      id: 'ask_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      aiId: params.aiId,
      aiName: params.aiName || char?.name || 'AI 角色',
      aiAvatar: char?.avatar,
      actionType: (params.actionType as AgentActionType) || 'app_navigate',
      actionTitle: params.actionTitle,
      sceneName: params.sceneName,
      description:
        params.description ||
        `【${params.aiName}】请求在当前【${params.sceneName}】场景下执行【${params.actionTitle}】。`,
      timestamp: Date.now(),
      resolve: (decision) => {
        if (this.activeResolve !== resolve && !this.activePrompt) {
          return;
        }
        this.activeResolve = null;
        this.activePrompt = null;
        this.notify(null);

        if (decision === 'ALLOW_ALWAYS') {
          permissionManager.updateAiPermission(params.aiId, targetPermId, 'ALLOW', 'USER');
          resolve({ allowed: true, always: true });
        } else if (decision === 'ALLOW_ONCE') {
          resolve({ allowed: true, always: false });
        } else {
          resolve({ allowed: false });
        }

        this.showNext();
      },
    };

    this.activePrompt = prompt;
    this.notify(prompt);
  }

  public requestUserConfirmation(
    params: AskConfirmationParams
  ): Promise<{ allowed: boolean; always?: boolean }> {
    if (typeof window === 'undefined' || aiCapabilityGuard.isPaused()) {
      return Promise.resolve({ allowed: false });
    }
    return new Promise((resolve) => {
      this.queue.push({ params, resolve });
      this.showNext();
    });
  }
}

export const askPromptBridge = AskPromptBridge.getInstance();
