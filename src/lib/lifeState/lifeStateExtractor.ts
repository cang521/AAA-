import { ChatMessage, LifeEvent, LifeEventStatus, LifeEventType } from '../../types';
import { apiFetch } from '../localBackend';
import { loadApiConfig, loadUserProfile } from '../storage';
import { loadProactiveSettings } from '../proactive/proactiveStore';
import {
  getLifeEventsSync,
  resolveLifeEvent,
  saveLifeEvent,
  updateLifeEvent,
} from './lifeStateStore';

let isExtracting = false;
let lastExtractTime = 0;

/**
 * @deprecated Normal private chat MUST NOT call this standalone endpoint (handled inside the single main /api/gemini/chat response via lifeStatePatch).
 * Retained solely for standalone offline-session summaries.
 */
export async function triggerLifeStateExtraction(
  messages: ChatMessage[],
  characterId?: string
): Promise<void> {
  const settings = loadProactiveSettings();
  if (settings.lifeState?.enabled === false || settings.lifeState?.autoExtractFromChat === false) {
    return;
  }

  // Rate limit: extract at most once every 30 seconds
  const now = Date.now();
  if (now - lastExtractTime < 30000 || isExtracting) {
    return;
  }

  // Filter last 10 messages
  const recent = messages.slice(-10);
  if (recent.length === 0) return;

  // Ensure there is at least one user message in recent messages
  const userMsgs = recent.filter((m) => m.sender === 'user');
  if (userMsgs.length === 0) return;

  isExtracting = true;
  lastExtractTime = now;

  try {
    const existingEvents = getLifeEventsSync();
    const userProfile = loadUserProfile();
    const apiConfig = loadApiConfig();

    const res = await apiFetch('/api/gemini/extract-life-events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: recent.map((m) => ({
          sender: m.sender,
          text: m.text,
          timestamp: m.timestamp,
        })),
        existingEvents,
        userProfile,
        apiConfig,
      }),
    });

    const data = await res.json();
    if (data.success && Array.isArray(data.events)) {
      for (const item of data.events) {
        if (item.action === 'resolve' && item.id) {
          await resolveLifeEvent(item.id, item.resolutionSummary || item.latestProgress);
        } else if (item.action === 'update' && item.id) {
          await updateLifeEvent(item.id, {
            latestProgress: item.latestProgress,
            resolutionSummary: item.resolutionSummary,
            status: item.status as LifeEventStatus,
            summary: item.summary || undefined,
          });
        } else if (item.action === 'create' && item.title) {
          const nowMs = Date.now();
          let followUpDelayMs = 3600000 * 12; // Default 12 hours
          if (typeof item.dueHours === 'number' && item.dueHours > 0) {
            followUpDelayMs = 3600000 * Math.min(item.dueHours, 72);
          } else if (item.type === 'recent_emotion') {
            followUpDelayMs = 3600000 * 4; // e.g. "今天特别累" -> 4h
          } else if (item.type === 'future_plan') {
            followUpDelayMs = 3600000 * 5; // e.g. "下午去见客户" -> 5h
          } else if (item.type === 'health_status') {
            followUpDelayMs = 3600000 * 6;
          }

          await saveLifeEvent({
            title: item.title,
            type: (item.type as LifeEventType) || 'custom',
            summary: item.summary || item.title,
            status: (item.status as LifeEventStatus) || 'ongoing',
            importance: item.importance || 3,
            latestProgress: item.latestProgress,
            nextFollowUpAt: nowMs + followUpDelayMs,
            sourceType: 'chat_extraction',
            allowedCharacterIds: characterId ? [characterId] : undefined,
            sourceMessageIds: userMsgs.map((m) => m.id),
          });
        }
      }
    }
  } catch (err) {
    console.warn('[LifeStateExtractor] Background extraction warning:', err);
  } finally {
    isExtracting = false;
  }
}
