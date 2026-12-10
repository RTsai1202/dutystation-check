import React from 'react';

// 手提無線電圖示（lucide 沒有這款，依 lucide 線條風格自繪）
export const WalkieTalkieIcon: React.FC<{ size?: number; className?: string }> = ({ size = 24, className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M9 2v5" />
    <rect x="6" y="7" width="12" height="15" rx="2" />
    <path d="M10 11h4" />
    <path d="M10 14h4" />
    <circle cx="12" cy="18" r="0.5" fill="currentColor" />
  </svg>
);
