import type { TokenCandidate } from '../types/terminal';

interface TokenAvatarProps {
  token: Pick<TokenCandidate, 'ticker' | 'avatarHue' | 'avatarAccent' | 'avatarShape'>;
  size?: number;
}

export function TokenAvatar({ token, size = 34 }: TokenAvatarProps) {
  const { avatarHue, avatarAccent, avatarShape } = token;

  const renderGlyph = () => {
    switch (avatarShape) {
      case 'spark':
        return <path d="M12 3.5l2.1 6.4L20.5 12l-6.4 2.1L12 20.5l-2.1-6.4L3.5 12l6.4-2.1L12 3.5z" fill={avatarAccent} />;
      case 'orbit':
        return (
          <>
            <circle cx="12" cy="12" r="3.2" fill={avatarAccent} />
            <ellipse cx="12" cy="12" rx="7.5" ry="3.2" transform="rotate(-28 12 12)" stroke={avatarAccent} strokeWidth="1.7" fill="none" />
          </>
        );
      case 'diamond':
        return (
          <>
            <polygon points="12,3.8 20.2,12 12,20.2 3.8,12" stroke={avatarAccent} strokeWidth="1.8" fill="none" />
            <polygon points="12,7.5 16.5,12 12,16.5 7.5,12" fill={avatarAccent} />
          </>
        );
      case 'prism':
        return <polygon points="12,4.5 19.5,18.2 4.5,18.2" stroke={avatarAccent} strokeWidth="1.8" fill={avatarAccent} fillOpacity="0.28" strokeLinejoin="round" />;
      case 'hex':
        return <polygon points="12,3.8 19,7.9 19,16.1 12,20.2 5,16.1 5,7.9" stroke={avatarAccent} strokeWidth="1.8" fill="none" />;
      case 'bolt':
        return <path d="M13.4 3.8L6.2 13h5l-.6 7.2L17.8 11h-5l.6-7.2z" fill={avatarAccent} strokeLinejoin="round" />;
      case 'cube':
        return (
          <>
            <polygon points="12,4.2 19,8 19,16 12,19.8 5,16 5,8" stroke={avatarAccent} strokeWidth="1.6" fill="none" />
            <path d="M5 8l7 4 7-4M12 12v7.8" stroke={avatarAccent} strokeWidth="1.5" fill="none" />
          </>
        );
      case 'wave':
        return <path d="M4 13.5c2.2-5 4.2 5 6.4 0s4.2-5 6.4 0 2.4-2.5 3.2-2.5" stroke={avatarAccent} strokeWidth="2.1" strokeLinecap="round" fill="none" />;
      case 'leaf':
        return <path d="M18.5 5.5C11 5.5 6 10.5 6 18c7.5 0 12.5-5 12.5-12.5zm0 0L8 16" stroke={avatarAccent} strokeWidth="1.8" strokeLinecap="round" fill={avatarAccent} fillOpacity="0.25" />;
      case 'rings':
        return (
          <>
            <circle cx="9.6" cy="12" r="4.3" stroke={avatarAccent} strokeWidth="1.7" fill="none" />
            <circle cx="14.4" cy="12" r="4.3" stroke={avatarAccent} strokeWidth="1.7" fill="none" />
          </>
        );
      case 'grid':
        return (
          <>
            <rect x="5.5" y="5.5" width="5" height="5" rx="1" fill={avatarAccent} />
            <rect x="13.5" y="5.5" width="5" height="5" rx="1" fill={avatarAccent} fillOpacity="0.55" />
            <rect x="5.5" y="13.5" width="5" height="5" rx="1" fill={avatarAccent} fillOpacity="0.55" />
            <rect x="13.5" y="13.5" width="5" height="5" rx="1" fill={avatarAccent} />
          </>
        );
      case 'arc':
      default:
        return (
          <>
            <path d="M5.5 16.5a7.2 7.2 0 1 1 13 0" stroke={avatarAccent} strokeWidth="2" strokeLinecap="round" fill="none" />
            <circle cx="12" cy="14.5" r="2.2" fill={avatarAccent} />
          </>
        );
    }
  };

  return (
    <div
      className="shrink-0 rounded-full flex items-center justify-center ring-1 ring-black/5 dark:ring-white/10"
      style={{ width: size, height: size, backgroundColor: avatarHue }}
      aria-hidden="true"
    >
      <svg width={Math.round(size * 0.68)} height={Math.round(size * 0.68)} viewBox="0 0 24 24">
        {renderGlyph()}
      </svg>
    </div>
  );
}
