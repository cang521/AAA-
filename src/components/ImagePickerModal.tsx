import React, { useState } from 'react';
import { X, Upload, Image as ImageIcon } from 'lucide-react';
import { StableTextInput } from './common/StableTextInput';
import { pickImageWithRecovery } from '../lib/chatImagePicker';

interface ImagePickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectImage: (imageUrl: string) => void;
  title?: string;
}

export const ImagePickerModal: React.FC<ImagePickerModalProps> = ({
  isOpen,
  onClose,
  onSelectImage,
  title = '选取图片',
}) => {
  const [customUrl, setCustomUrl] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [isPicking, setIsPicking] = useState(false);

  if (!isOpen) return null;

  const handlePickLocalImage = async () => {
    setPickerError(null);
    setIsPicking(true);
    try {
      const result = await pickImageWithRecovery({
        scope: 'shared_image_modal',
        accept: 'image/*',
        maxWidth: 1440,
        maxHeight: 1440,
        quality: 0.85,
        maxFileSizeBytes: 600 * 1024,
      });
      if (result.cancelled) return;
      if (!result.success || !result.dataUrl) {
        setPickerError(result.error || '未能读取所选图片，请重试');
        return;
      }
      setPreview(result.dataUrl);
      setCustomUrl('');
    } finally {
      setIsPicking(false);
    }
  };

  const handleConfirm = () => {
    if (preview) {
      onSelectImage(preview);
    } else if (customUrl.trim()) {
      onSelectImage(customUrl.trim());
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div className="wx-modal-card w-full max-w-sm rounded-3xl bg-zinc-900 border border-zinc-800 p-5 text-white shadow-2xl">
        <div className="wx-divider flex items-center justify-between border-b border-zinc-800 pb-3 mb-4">
          <h3 className="wx-primary-text font-semibold text-base flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-emerald-400 wx-green-text" />
            {title}
          </h3>
          <button
            onClick={onClose}
            className="wx-header-action wx-muted-text p-1 rounded-full text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Local File Upload (unified native-first picker) */}
        <div className="mb-4 space-y-2">
          <button
            type="button"
            disabled={isPicking}
            onClick={() => void handlePickLocalImage()}
            className="wx-sub-card wx-divider flex flex-col items-center justify-center w-full h-24 border-2 border-dashed border-zinc-700 hover:border-emerald-500/60 rounded-2xl cursor-pointer bg-zinc-850 hover:bg-zinc-800 transition disabled:opacity-60"
          >
            <Upload className="w-6 h-6 text-zinc-400 wx-muted-text mb-1" />
            <span className="wx-primary-text text-xs text-zinc-300 font-medium">
              {isPicking ? '正在打开相册...' : '从手机相册上传图片'}
            </span>
            <span className="wx-muted-text text-[10px] text-zinc-500 mt-0.5">支持 PNG, JPG, WebP</span>
          </button>
          {pickerError && (
            <p className="text-[11px] text-rose-400 leading-snug px-1">{pickerError}</p>
          )}
        </div>

        {/* URL Input */}
        <div className="mb-4">
          <label className="wx-secondary-text block text-xs text-zinc-400 mb-1">图片 URL 链接</label>
          <StableTextInput
            type="text"
            placeholder="https://..."
            value={customUrl}
            onValueChange={(nextVal) => {
              setCustomUrl(nextVal);
              setPreview(nextVal);
            }}
            className="wx-modal-input w-full px-3 py-2 text-xs rounded-xl bg-zinc-800 border border-zinc-700 text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
          />
        </div>

        {/* Selected Image Preview */}
        {preview && (
          <div className="wx-sub-card mb-4 p-2.5 rounded-2xl bg-zinc-850 border border-zinc-800 flex items-center gap-3">
            <img src={preview} alt="预览" className="wx-avatar w-12 h-12 rounded-xl object-cover border border-zinc-700" />
            <div className="flex-1 min-w-0 text-xs">
              <p className="wx-primary-text text-zinc-200 font-medium truncate">已选图片预览</p>
              <button
                type="button"
                onClick={() => {
                  setPreview(null);
                  setCustomUrl('');
                }}
                className="text-[10px] text-rose-400 hover:underline mt-0.5"
              >
                清除选择
              </button>
            </div>
          </div>
        )}

        {/* Action buttons */}
        <div className="wx-divider flex gap-2 justify-end pt-2 border-t border-zinc-800">
          <button
            onClick={onClose}
            className="wx-btn-secondary px-4 py-2 text-xs rounded-xl bg-zinc-800 text-zinc-300 hover:bg-zinc-700 transition"
          >
            取消
          </button>
          <button
            onClick={handleConfirm}
            disabled={!preview && !customUrl.trim()}
            className="wx-btn-primary px-4 py-2 text-xs font-medium rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-white transition shadow-sm"
          >
            确认使用
          </button>
        </div>
      </div>
    </div>
  );
};
