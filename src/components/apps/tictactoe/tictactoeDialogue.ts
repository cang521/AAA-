import { AiCharacter, ApiConfig, ApiLog, TicTacToeMove, TicTacToePiece } from '../../../types';
import { apiFetch } from '../../../lib/localBackend';

export type TicTacToeSituation =
  | 'ai_win'        // AI获胜
  | 'player_win'    // AI失败
  | 'draw';         // 平局

export interface TicTacToeGameSummary {
  mode: 'pve' | 'eve';
  result: 'player_win' | 'ai_win' | 'draw' | 'ai1_win' | 'ai2_win';
  totalMoves: number;
  durationSec: number;
  finalBoard: TicTacToePiece[];
  moves: TicTacToeMove[];
  winningLine: [number, number, number] | null;
  speakerSymbol: 'X' | 'O';
  opponentName: string;
}

interface GetTicTacToeDialogueParams {
  character: AiCharacter;
  situation: TicTacToeSituation;
  difficulty: string;
  gameSummary: TicTacToeGameSummary;
  apiConfig?: ApiConfig;
  onAddApiLog?: (log: ApiLog) => void;
}

/**
 * Generate fallback character-specific lines based on persona keywords and user requirements
 */
function getTemplateDialogue(char: AiCharacter, situation: TicTacToeSituation): string {
  const persona = (char.persona || '').toLowerCase();
  const isTsundereOrCeo =
    persona.includes('总裁') || persona.includes('冷') || persona.includes('傲娇') || persona.includes('严肃');
  const isGentleSister =
    persona.includes('温柔') || persona.includes('学姐') || persona.includes('贴心') || persona.includes('甜美');
  const isPlayful =
    persona.includes('活泼') || persona.includes('可爱') || persona.includes('调皮') || persona.includes('妹');

  switch (situation) {
    case 'ai_win':
      if (isTsundereOrCeo) {
        return '胜负已定。想赢我，下次可别再露出破绽。';
      }
      if (isGentleSister) {
        return '这局是我赢啦，不过你刚才下得也很漂亮哦。';
      }
      if (isPlayful) {
        return '嘿嘿，这局被我拿下啦！下次可要更认真哦~';
      }
      return '这局我赢了，但你的几步落子也很有威胁。';

    case 'player_win':
      if (isTsundereOrCeo) {
        return '……这局算你厉害。别得意，下局我会赢回来。';
      }
      if (isGentleSister) {
        return '你真的很厉害呀，最后那一步我完全没防住呢~';
      }
      if (isPlayful) {
        return '呜哇，被你骗到啦！这局算你厉害，下局再来！';
      }
      return '你抓住了整局的关键机会，这一局确实是你更强。';

    case 'draw':
      if (isTsundereOrCeo) {
        return '平局！谁都没赢。看来你还算有点本事。';
      }
      if (isGentleSister) {
        return '平局！谁都没赢呢，我们真有默契~';
      }
      if (isPlayful) {
        return '平局！谁都没赢，满盘都填满啦！再来！';
      }
      return '平局！谁都没赢。势均力敌的一局。';

    default:
      return '这一局结束了，棋盘虽小，胜负却很精彩。';
  }
}

/**
 * Fetch dynamic AI dialogue (async with instant fallback)
 */
export async function getTicTacToeDialogue({
  character,
  situation,
  difficulty,
  gameSummary,
  apiConfig,
  onAddApiLog,
}: GetTicTacToeDialogueParams): Promise<string> {
  const fallback = getTemplateDialogue(character, situation);

  // If no API key or Base URL configured, return fallback immediately
  if (!apiConfig?.textApiConfig?.apiKey && !apiConfig?.textApiConfig?.baseUrl) {
    return fallback;
  }

  try {
    const res = await apiFetch('/api/gemini/tictactoe-commentary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        character,
        situation,
        difficulty,
        gameSummary,
        apiConfig,
      }),
    });

    if (res.ok) {
      const data = await res.json();
      if (data.success && data.data?.speech) {
        if (data.apiLog && onAddApiLog) {
          onAddApiLog(data.apiLog);
        }
        return data.data.speech;
      }
    }
  } catch (e) {
    console.warn('Live AI speech generation for TicTacToe error, using persona template', e);
  }

  return fallback;
}
