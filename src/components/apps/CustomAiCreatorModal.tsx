import React, { useState } from 'react';
import {
  X,
  Upload,
  Sparkles,
  User,
  Plus,
  Trash2,
  Check,
  Smile,
  ImageIcon,
  MessageSquare,
  Brain,
  Cpu,
} from 'lucide-react';
import { AiCharacter, AiIdentityMode } from '../../types';
import { ensureAiMemoryVault } from '../../lib/aiMemoryVaultDb';
import { DEFAULT_AI_AVATAR } from '../../lib/storage';
import { generateNotificationAvatarThumbnail } from '../../lib/notificationAvatar';
import { compressImage } from '../../lib/imageCompressor';
import { pickImageWithRecovery } from '../../lib/chatImagePicker';
import { StableTextInput } from '../common/StableTextInput';
import { StableTextarea } from '../common/StableTextarea';

interface CustomAiCreatorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreateCharacter: (character: AiCharacter) => Promise<void> | void;
}

export const CustomAiCreatorModal: React.FC<CustomAiCreatorModalProps> = ({
  isOpen,
  onClose,
  onCreateCharacter,
}) => {
  // Form State
  const [name, setName] = useState('');
  const [wxid, setWxid] = useState('');
  const [relationship, setRelationship] = useState('');
  const [avatar, setAvatar] = useState(DEFAULT_AI_AVATAR);
  const [customAvatarUrl, setCustomAvatarUrl] = useState('');
  const [persona, setPersona] = useState('');
  const [identityMode, setIdentityMode] = useState<'auto' | AiIdentityMode>('auto');
  const [personality, setPersonality] = useState('');
  const [greeting, setGreeting] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [memories, setMemories] = useState<string[]>([]);
  const [newMemory, setNewMemory] = useState('');
  const [modelName, setModelName] = useState('');
  const [systemPromptPrefix, setSystemPromptPrefix] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [activeAvatarTab, setActiveAvatarTab] = useState<'upload' | 'url'>('upload');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const isSavingRef = React.useRef(false);

  const nameRef = React.useRef<HTMLInputElement | null>(null);
  const wxidRef = React.useRef<HTMLInputElement | null>(null);
  const personaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const personalityRef = React.useRef<HTMLTextAreaElement | null>(null);
  const greetingRef = React.useRef<HTMLInputElement | null>(null);
  const relationshipRef = React.useRef<HTMLInputElement | null>(null);
  const tagsRef = React.useRef<HTMLInputElement | null>(null);
  const newMemoryRef = React.useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  // Handle local photo file upload (compressed to prevent Android WebView localStorage QuotaExceededError)
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSaveError(null);
    try {
      if (file.type === 'image/svg+xml' && file.size <= 64 * 1024) {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            setAvatar(reader.result);
          }
        };
        reader.readAsDataURL(file);
        return;
      }
      const compressed = await compressImage(file, {
        maxWidth: 512,
        maxHeight: 512,
        quality: 0.82,
        maxFileSizeBytes: 150 * 1024,
      });
      setAvatar(compressed.dataUrl);
    } catch {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setAvatar(reader.result);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  // Generate random wxid based on name
  const handleGenerateWxid = () => {
    const currentName = nameRef.current?.value || name;
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const cleanPrefix = currentName.trim()
      ? currentName.trim().toLowerCase().replace(/[^a-zA-Z0-9]/g, '') || 'ai_friend'
      : 'ai_char';
    setWxid(`${cleanPrefix}_${randomSuffix}`);
  };

  // Add memory entry
  const handleAddMemory = () => {
    const val = (newMemoryRef.current?.value !== undefined ? newMemoryRef.current.value : newMemory).trim();
    if (val) {
      setMemories([...memories, val]);
      setNewMemory('');
      if (newMemoryRef.current) newMemoryRef.current.value = '';
    }
  };

  // Delete memory entry
  const handleDeleteMemory = (index: number) => {
    setMemories(memories.filter((_, i) => i !== index));
  };

  // Handle final submission
  const handleSave = async () => {
    if (isSavingRef.current) return;
    isSavingRef.current = true;
    setIsSaving(true);
    setSaveError(null);

    try {
      const finalName = (nameRef.current?.value !== undefined ? nameRef.current.value : name).trim() || '自定义 AI';
      const finalWxid = (wxidRef.current?.value !== undefined ? wxidRef.current.value : wxid).trim() || `ai_${Date.now().toString().slice(-6)}`;
      let finalAvatar = avatar || DEFAULT_AI_AVATAR;
      if (finalAvatar.startsWith('data:image/') && !finalAvatar.startsWith('data:image/svg+xml') && finalAvatar.length > 260 * 1024) {
        try {
          const compressed = await compressImage(finalAvatar, {
            maxWidth: 512,
            maxHeight: 512,
            quality: 0.8,
            maxFileSizeBytes: 150 * 1024,
          });
          finalAvatar = compressed.dataUrl;
        } catch {
          // Keep original avatar; strict persistence will verify & report if quota exceeded
        }
      }
      const finalPersona = (personaRef.current?.value !== undefined ? personaRef.current.value : persona).trim();
      const finalPersonality = (personalityRef.current?.value !== undefined ? personalityRef.current.value : personality).trim();
      const finalGreeting = (greetingRef.current?.value !== undefined ? greetingRef.current.value : greeting).trim();
      const finalRelationship = (relationshipRef.current?.value !== undefined ? relationshipRef.current.value : relationship).trim() || '好友';
      const rawTags = (tagsRef.current?.value !== undefined ? tagsRef.current.value : tagsInput);
      const finalTags = rawTags
        .split(/[,，、\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);

      let notificationAvatar: string | undefined;
      try {
        const thumbRes = await generateNotificationAvatarThumbnail(finalAvatar, { timeoutMs: 800 });
        if (thumbRes.dataUrl) {
          notificationAvatar = thumbRes.dataUrl;
        }
      } catch {
        // Non-blocking: lazy backfill will retry when needed
      }

      const resolvedIdentityMode: AiIdentityMode =
        identityMode === 'auto' ? (finalPersona ? 'roleplay' : 'native_ai') : identityMode;

      const newChar: AiCharacter = {
        id: `char_custom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: finalName,
        wxid: finalWxid,
        avatar: finalAvatar,
        notificationAvatar,
        identityMode: resolvedIdentityMode,
        persona: finalPersona,
        personality: finalPersonality,
        relationship: finalRelationship,
        greeting: finalGreeting,
        memories: memories,
        isLocked: false,
        tags: finalTags,
        createdAt: Date.now(),
        isCustom: true,
        modelConfig:
          modelName.trim() || systemPromptPrefix.trim()
            ? {
                modelName: modelName.trim() || undefined,
                systemPromptPrefix: systemPromptPrefix.trim() || undefined,
              }
            : undefined,
      };

      // Must persist and verify BEFORE closing modal or creating memory vault
      await onCreateCharacter(newChar);

      // Automatically initialize isolated local memory vault AFTER persistence succeeds
      ensureAiMemoryVault(newChar.id, newChar.name).catch((err) => {
        console.warn('Failed to ensure memory vault on character creation:', err);
      });

      onClose();
    } catch (err: any) {
      console.error('[CustomAiCreatorModal] Save character failed:', err);
      setSaveError(err?.message || '角色保存失败，请检查存储空间后重试');
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 animate-fadeIn">
      <div className="wx-modal-card w-full max-w-md rounded-3xl bg-zinc-900 border border-zinc-750 text-white shadow-2xl flex flex-col max-h-[92vh] overflow-hidden">
        {/* Modal Header */}
        <div className="wx-modal-header p-4 border-b border-zinc-800 flex items-center justify-between bg-zinc-900/90 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 flex items-center justify-center shadow-md">
              <Sparkles className="w-4 h-4 text-white" />
            </div>
            <div>
              <h3 className="wx-primary-text font-semibold text-sm text-zinc-100">创建自定义 AI 好友</h3>
              <p className="wx-secondary-text text-[10px] text-zinc-400">设定人设、性格、记忆与头像，打造专属 AI 角色</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="wx-header-action wx-muted-text p-1 rounded-full text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Section 1: Avatar Selector */}
          <div className="space-y-2">
            <label className="wx-primary-text block text-[11px] font-semibold text-zinc-300">1. AI 头像设置 (支持相册上传与 URL)</label>
            <div className="flex items-center gap-3">
              <div className="relative group shrink-0">
                <img
                  src={avatar}
                  alt=""
                  className="wx-avatar w-16 h-16 rounded-2xl object-cover border-2 border-emerald-500/80 shadow-lg"
                />
              </div>

              <div className="flex-1 space-y-1.5">
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      setActiveAvatarTab('upload');
                      setSaveError(null);
                      const res = await pickImageWithRecovery({
                        scope: 'ai_avatar_create',
                        accept: 'image/*',
                        maxWidth: 512,
                        maxHeight: 512,
                        quality: 0.82,
                        maxFileSizeBytes: 150 * 1024,
                      });
                      if (res.cancelled) return;
                      if (!res.success || !res.dataUrl) {
                        setSaveError(res.error || '未能读取头像图片，请重试');
                        return;
                      }
                      setAvatar(res.dataUrl);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-medium transition cursor-pointer flex items-center gap-1 ${
                      activeAvatarTab === 'upload'
                        ? 'wx-btn-primary bg-emerald-600 text-white'
                        : 'wx-btn-secondary bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Upload className="w-3 h-3" />
                    <span>相册上传</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveAvatarTab('url')}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-medium transition ${
                      activeAvatarTab === 'url'
                        ? 'wx-btn-primary bg-emerald-600 text-white'
                        : 'wx-btn-secondary bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    输入 URL
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAvatar(DEFAULT_AI_AVATAR);
                      setCustomAvatarUrl('');
                    }}
                    className="wx-btn-secondary px-2.5 py-1 rounded-lg text-[10px] font-medium bg-zinc-800 text-zinc-400 hover:text-zinc-200 transition"
                  >
                    默认图标
                  </button>
                </div>

                {activeAvatarTab === 'url' && (
                  <StableTextInput
                    type="text"
                    placeholder="https://..."
                    value={customAvatarUrl}
                    onValueChange={(nextUrl) => {
                      setCustomAvatarUrl(nextUrl);
                      if (nextUrl.trim()) setAvatar(nextUrl.trim());
                    }}
                    className="wx-modal-input w-full px-2.5 py-1.5 rounded-xl bg-zinc-800 border border-zinc-700 text-white text-[11px] placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
                  />
                )}
              </div>
            </div>
          </div>

          {/* Section 2: Basic Info (Name, Wxid, Relationship) */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="wx-primary-text block text-[11px] font-semibold text-zinc-300 mb-1">
                2. AI 昵称 / 姓名 <span className="text-rose-400">*</span>
              </label>
              <StableTextInput
                ref={nameRef}
                type="text"
                placeholder="输入 AI 昵称"
                value={name}
                onValueChange={setName}
                className="wx-modal-input w-full px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-white focus:outline-none focus:border-emerald-500 text-xs"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="wx-primary-text text-[11px] font-semibold text-zinc-300">微信号 (wxid)</label>
                <button
                  type="button"
                  onClick={handleGenerateWxid}
                  className="wx-green-text text-[10px] text-emerald-400 hover:underline"
                >
                  随机生成
                </button>
              </div>
              <StableTextInput
                ref={wxidRef}
                type="text"
                placeholder="输入微信号"
                value={wxid}
                onValueChange={setWxid}
                className="wx-modal-input w-full px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-white focus:outline-none focus:border-emerald-500 text-xs font-mono"
              />
            </div>
          </div>

          {/* Relationship & Tags */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="wx-primary-text block text-[11px] font-semibold text-zinc-300 mb-1">与用户的关系</label>
              <StableTextInput
                ref={relationshipRef}
                type="text"
                placeholder="例如: 好友 / 导师 / 伙伴"
                value={relationship}
                onValueChange={setRelationship}
                className="wx-modal-input w-full px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-white focus:outline-none focus:border-emerald-500 text-xs"
              />
            </div>

            <div>
              <label className="wx-primary-text block text-[11px] font-semibold text-zinc-300 mb-1">分类标签 (逗号分隔)</label>
              <StableTextInput
                ref={tagsRef}
                type="text"
                placeholder="例如: 自定义, 治愈, 学霸"
                value={tagsInput}
                onValueChange={setTagsInput}
                className="wx-modal-input w-full px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-white focus:outline-none focus:border-emerald-500 text-xs"
              />
            </div>
          </div>

          {/* Section 2.5: AI Identity Mode */}
          <div className="space-y-1.5">
            <label className="wx-primary-text text-[11px] font-semibold text-zinc-300 flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-emerald-400 wx-green-text" />
              <span>AI 身份模式</span>
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'auto', label: '自动判断' },
                  { id: 'native_ai', label: '原生AI模式' },
                  { id: 'roleplay', label: '角色扮演模式' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setIdentityMode(opt.id)}
                  className={`py-1.5 px-2 rounded-xl text-[10px] font-medium border transition cursor-pointer ${
                    identityMode === opt.id
                      ? 'wx-btn-primary bg-emerald-600/90 border-emerald-500 text-white'
                      : 'wx-btn-secondary bg-zinc-800 border-zinc-700 text-zinc-300 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="wx-muted-text text-[10px] text-zinc-400 leading-relaxed">
              {identityMode === 'native_ai' || (identityMode === 'auto' && !persona.trim())
                ? '原生AI模式：保留真实AI身份，不强制扮演人类或虚构日常；仅使用你填写的语气、记忆与关系偏好。'
                : '角色扮演模式：严格按下方人设、身份、背景与性格参与对话。'}
            </p>
          </div>

          {/* Section 3: AI Persona (Background, Identity, Story) */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="wx-primary-text text-[11px] font-semibold text-zinc-300 flex items-center gap-1">
                <User className="w-3.5 h-3.5 text-emerald-400 wx-green-text" />
                <span>3. AI 人设与背景经历 (System Persona)</span>
              </label>
              <span className="wx-muted-text text-[10px] text-zinc-500">{persona.length} 字</span>
            </div>
            <StableTextarea
              ref={personaRef}
              rows={3}
              placeholder="留空则默认原生AI模式；如需角色扮演，可自由输入身份、经历、背景故事……"
              value={persona}
              onValueChange={setPersona}
              className="wx-modal-input w-full px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-white focus:outline-none focus:border-emerald-500 leading-relaxed text-xs placeholder-zinc-500"
            />
          </div>

          {/* Section 4: AI Personality (Tone, Habits, Speech style) */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="wx-primary-text text-[11px] font-semibold text-zinc-300 flex items-center gap-1">
                <Smile className="w-3.5 h-3.5 text-amber-400" />
                <span>4. 性格特征与说话口吻风格 (Personality & Tone)</span>
              </label>
              <span className="wx-muted-text text-[10px] text-zinc-500">{personality.length} 字</span>
            </div>
            <StableTextarea
              ref={personalityRef}
              rows={3}
              placeholder="描述性格（傲娇/温柔/冷静/活泼）、说话语气习惯（爱用波浪号~、口头禅、严肃理性）、喜好与禁忌等……"
              value={personality}
              onValueChange={setPersonality}
              className="wx-modal-input w-full px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-white focus:outline-none focus:border-emerald-500 leading-relaxed text-xs placeholder-zinc-500"
            />
          </div>

          {/* Section 5: Opening Greeting */}
          <div>
            <label className="wx-primary-text block text-[11px] font-semibold text-zinc-300 mb-1 flex items-center gap-1">
              <MessageSquare className="w-3.5 h-3.5 text-sky-400" />
              <span>5. 开场白 / 打招呼消息 (首条微信消息)</span>
            </label>
            <StableTextInput
              ref={greetingRef}
              type="text"
              placeholder="例如: 嗨！今天过得怎么样？有按时吃晚餐吗？✨"
              value={greeting}
              onValueChange={setGreeting}
              className="wx-modal-input w-full px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-white focus:outline-none focus:border-emerald-500 text-xs"
            />
          </div>

          {/* Section 6: Initial Long-Term Memories */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="wx-primary-text text-[11px] font-semibold text-zinc-300 flex items-center gap-1">
                <Brain className="w-3.5 h-3.5 text-purple-400" />
                <span>6. 初始长期记忆库 ({memories.length})</span>
              </label>
              <span className="wx-muted-text text-[10px] text-zinc-500">聊天时 AI 会通过 RAG 智能提取记忆</span>
            </div>

            <div className="flex gap-2">
              <StableTextInput
                ref={newMemoryRef}
                type="text"
                placeholder="添加初始记忆（如: 用户喜欢在深夜看书）..."
                value={newMemory}
                onValueChange={setNewMemory}
                onKeyDown={(e) => {
                  const native = e.nativeEvent as KeyboardEvent;
                  if (e.key === 'Enter' && !native.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    handleAddMemory();
                  }
                }}
                className="wx-modal-input flex-1 px-3 py-1.5 rounded-xl bg-zinc-800 border border-zinc-700 text-white text-xs focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={handleAddMemory}
                className="wx-btn-primary px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs flex items-center gap-1 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加</span>
              </button>
            </div>

            {memories.length > 0 && (
              <div className="wx-sub-card space-y-1.5 max-h-28 overflow-y-auto p-2 rounded-xl bg-zinc-950/60 border border-zinc-800">
                {memories.map((mem, idx) => (
                  <div
                    key={idx}
                    className="wx-card flex items-center justify-between p-1.5 rounded-lg bg-zinc-800/80 text-[11px] border border-zinc-750"
                  >
                    <span className="wx-primary-text truncate max-w-[85%] text-zinc-200">{mem}</span>
                    <button
                      type="button"
                      onClick={() => handleDeleteMemory(idx)}
                      className="text-rose-400 hover:text-rose-300 p-0.5"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Optional Advanced Settings Accordion */}
          <div className="wx-divider border-t border-zinc-800 pt-3">
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="wx-secondary-text flex items-center justify-between w-full text-[11px] text-zinc-400 hover:text-zinc-200"
            >
              <span className="flex items-center gap-1">
                <Cpu className="w-3.5 h-3.5 text-indigo-400" />
                <span>高级模型与指令配置 (可选)</span>
              </span>
              <span>{showAdvanced ? '收起 ▲' : '展开 ▼'}</span>
            </button>

            {showAdvanced && (
              <div className="wx-sub-card mt-2.5 p-3 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2.5 animate-fadeIn">
                <div>
                  <label className="wx-secondary-text block text-[10px] text-zinc-400 mb-1">
                    指定专用模型 (留空则默认使用全局配置模型):
                  </label>
                  <StableTextInput
                    type="text"
                    placeholder="如: gemini-3.6-flash / gpt-4o / deepseek-chat"
                    value={modelName}
                    onValueChange={setModelName}
                    className="wx-modal-input w-full px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-700 text-white text-xs focus:outline-none focus:border-indigo-400"
                  />
                </div>

                <div>
                  <label className="wx-secondary-text block text-[10px] text-zinc-400 mb-1">
                    System Prompt 绝对前置法则 (最高优先级指令):
                  </label>
                  <StableTextarea
                    rows={2}
                    placeholder="例如: 无论任何情况，都禁止跳脱出古代修仙者的角色设定。"
                    value={systemPromptPrefix}
                    onValueChange={setSystemPromptPrefix}
                    className="wx-modal-input w-full px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-700 text-white text-xs focus:outline-none focus:border-indigo-400 leading-relaxed"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Independent Local Memory Notice */}
        <div className="wx-sub-card wx-secondary-text mx-4 mb-2 p-2.5 rounded-xl bg-emerald-950/30 border border-emerald-500/20 text-[11px] text-emerald-300/90 flex items-center gap-2">
          <Brain className="w-4 h-4 text-emerald-400 wx-green-text shrink-0" />
          <span><b>独立本地记忆空间</b>：创建后将自动为其建立专属记忆文件夹，支持导入各类大型文件，离线保存且严格隔离。</span>
        </div>

        {saveError && (
          <div className="mx-4 mb-2 p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-[11px] text-rose-200 leading-relaxed">
            {saveError}
          </div>
        )}

        {/* Modal Footer Actions */}
        <div className="wx-modal-footer p-3 border-t border-zinc-800 bg-zinc-900/90 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="wx-btn-secondary px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-300 text-xs font-medium transition"
          >
            取消
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={handleSave}
            className="wx-btn-primary px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-500 hover:from-emerald-500 hover:to-teal-400 disabled:opacity-60 text-white text-xs font-semibold shadow-md transition active:scale-95 flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            <span>{isSaving ? '正在保存...' : '完成创建并立即开聊'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
