"use client";

import Image from "next/image";
import { useState, type CSSProperties, type ReactNode } from "react";
import { avatarInitial } from "./avatar-initial";
import styles from "./avatar.module.css";

type AvatarProps = {
  profile: { displayName: string; username: string; image?: { url?: string } };
  size?: number;
  className?: string;
  children?: ReactNode;
};

export function Avatar({ profile, size = 44, className = "", children }: AvatarProps) {
  const url = profile.image?.url;
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <span
      className={`${styles.avatar} ${className}`}
      style={{ "--avatar-size": `${size}px` } as CSSProperties}
      aria-hidden
    >
      {url && url !== failedUrl
        ? <Image alt="" src={url} width={size} height={size} unoptimized onError={() => setFailedUrl(url)} />
        : avatarInitial(profile.displayName, profile.username)}
      {children}
    </span>
  );
}
