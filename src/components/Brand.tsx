interface LogoProps {
  className?: string;
}

export function Logo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M12 2.6 4.4 6.1v5.6c0 4.6 3.1 8.3 7.6 9.7 4.5-1.4 7.6-5.1 7.6-9.7V6.1L12 2.6Z"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
      <path
        d="M12 7.2c1.7 1.5 2.9 2.8 2.9 4.4a2.9 2.9 0 0 1-5.8 0c0-1 .4-1.8 1.2-2.6.2 1 .8 1.6 1.4 1.8-.1-1.3.1-2.4.3-3.6Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function BrandMark({ className }: LogoProps) {
  return (
    <div className={className}>
      <Logo className="h-[18px] w-[18px] text-accent" />
    </div>
  );
}
