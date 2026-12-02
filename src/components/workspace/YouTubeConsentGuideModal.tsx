'use client';

import React, { useEffect } from 'react';
import {
  X,
  ShieldCheck,
  ArrowRight,
  Link2,
  Loader2,
  Tv,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

interface YouTubeConsentGuideModalProps {
  open: boolean;
  isRedirecting?: boolean;
  onClose: () => void;
  onContinueToGoogle: () => void;
  onUseManualAdd: () => void;
}

export function YouTubeConsentGuideModal({
  open,
  isRedirecting = false,
  onClose,
  onContinueToGoogle,
  onUseManualAdd,
}: YouTubeConsentGuideModalProps) {
  useEffect(() => {
    if (!open) return;
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape' && !isRedirecting) onClose();
    }
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [open, isRedirecting, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Kết nối danh sách kênh YouTube của bạn"
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
    >
      <div
        onClick={() => {
          if (!isRedirecting) onClose();
        }}
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
      />

      <div className="relative z-10 flex w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-500">
              <Tv className="size-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                Kết nối danh sách kênh YouTube của bạn
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Cấp quyền chỉ-đọc (Read-Only) theo nhu cầu
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isRedirecting}
            onClick={onClose}
            aria-label="Đóng hướng dẫn kết nối YouTube"
            className="flex size-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-col gap-4 p-5">
          {/* Cam kết bảo mật */}
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs leading-relaxed text-[var(--text-primary)]">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" />
            <p>
              AniSub <strong>chỉ đọc</strong> danh sách các kênh công khai bạn
              đang đăng ký để tự động thêm vào kho phim cá nhân. Hệ thống tuyệt
              đối không chỉnh sửa hay xóa dữ liệu trên tài khoản của bạn.
            </p>
          </div>

          {/* Thẻ hướng dẫn trực quan 2 bước */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
            <p className="mb-3 text-xs font-semibold text-[var(--text-primary)]">
              Hướng dẫn nhanh 2 bước tại màn hình xác nhận Google:
            </p>
            <ol className="flex flex-col gap-3">
              <li className="flex items-start gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xs font-bold text-[var(--accent-primary)]">
                  1
                </span>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  Tại màn hình Google tiếp theo, bấm chữ{' '}
                  <strong className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[var(--text-primary)]">
                    &ldquo;Nâng cao&rdquo; (Advanced)
                  </strong>{' '}
                  ở góc dưới bên trái.
                </p>
              </li>
              <li className="flex items-start gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xs font-bold text-[var(--accent-primary)]">
                  2
                </span>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  Bấm dòng{' '}
                  <strong className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[var(--text-primary)]">
                    &ldquo;Đi tới ani-sub-silk.vercel.app&rdquo;
                  </strong>{' '}
                  ở dưới cùng để xác nhận cấp quyền — AniSub sẽ tự động đồng bộ
                  ngay khi quay lại.
                </p>
              </li>
            </ol>
          </div>

          {/* 2 nút hành động */}
          <div className="flex flex-col gap-2 pt-1">
            <Button
              type="button"
              disabled={isRedirecting}
              onClick={onContinueToGoogle}
              className="h-10 w-full rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-[var(--accent-foreground)] transition-opacity hover:opacity-90 cursor-pointer"
            >
              {isRedirecting ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" />
                  <span>Đang chuyển hướng sang Google...</span>
                </>
              ) : (
                <>
                  <span>Tiếp tục sang Google (2 bước)</span>
                  <ArrowRight className="ml-2 size-4" />
                </>
              )}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={isRedirecting}
              onClick={onUseManualAdd}
              className="h-10 w-full rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <Link2 className="mr-2 size-3.5 text-[var(--accent-primary)]" />
              <span>Thêm kênh thủ công bằng link (Không cần cấp quyền)</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
