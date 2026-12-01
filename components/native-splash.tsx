"use client";

import Image from "next/image";
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import type { AppSettings } from "@/lib/app-settings";
import { fallbackIcons } from "@/lib/pwa-icon-assets";
import styles from "./native-splash.module.css";

export const splashLogoUrl = "/pwa/superkeno-splash-logo.png";

export type SplashIdentity = Pick<AppSettings,
  "appName" | "logoUrl" | "icon512Url" | "splashImageUrl" |
  "themeColor" | "backgroundColor" | "splashTitle" | "splashMessage"
>;

type NativeSplashProps = {
  identity: SplashIdentity;
  preview?: boolean;
  offline?: boolean;
  notice?: string;
  busy?: boolean;
  onOpen?: () => void;
  onRetry?: () => void;
  children?: ReactNode;
};

function imageSource(value: string) {
  const source = value.trim();
  return /^(?:https:\/\/|\/(?![/\\]))/i.test(source) ? source : "";
}

function getLogo(identity: SplashIdentity, offline: boolean) {
  const configured = imageSource(identity.logoUrl);
  // The historical upload uses the install icon as a logo. Later logo uploads take precedence.
  if (offline || !configured || configured === identity.icon512Url.trim() ||
      /(?:\/|-)superkeno-icon-512\.png(?:[?#]|$)/i.test(configured)) return splashLogoUrl;
  return configured;
}

function safeColor(value: string, fallback: string) {
  return /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value) ? value : fallback;
}

function SplashMark({ logo, appName }: { logo: string; appName: string }) {
  const [source, setSource] = useState(logo);
  const isContingency = source === fallbackIcons.icon512;
  const nextSource = source === splashLogoUrl ? fallbackIcons.icon512 : splashLogoUrl;
  return (
    <div className={styles.mark}>
      <Image
        alt={"Logotipo de " + appName}
        className={styles.logo}
        height={800}
        width={800}
        loading="eager"
        onError={isContingency ? undefined : () => {
          setSource((current) => current === source ? nextSource : current);
        }}
        // Keep the exact cache key under both old and new workers.
        overrideSrc={source === splashLogoUrl || isContingency ? source : undefined}
        src={source}
        unoptimized
      />
    </div>
  );
}

export function NativeSplash({
  identity, preview = false, offline = false, notice, busy = true, onOpen, onRetry, children,
}: NativeSplashProps) {
  const titleId = useId();
  const Surface = preview ? "div" : "main";
  const Title = preview ? "h3" : "h1";
  const logo = getLogo(identity, offline);
  const artwork = offline ? "" : imageSource(identity.splashImageUrl);
  const style = {
    "--splash-theme": safeColor(identity.themeColor, "#c4a454"),
    "--splash-background": safeColor(identity.backgroundColor, "#0b3829"),
  } as CSSProperties;

  return (
    <Surface aria-labelledby={titleId} className={preview ? styles.splash + " " + styles.preview : styles.splash} style={style}>
      <div aria-hidden="true" className={styles.atmosphere}>
        {artwork && <Image alt="" className={styles.artwork} fill sizes="100vw" src={artwork} unoptimized />}
      </div>

      <div className={styles.content}>
        <Title className={styles.visuallyHidden} id={titleId}>{identity.splashTitle.trim() || identity.appName}</Title>
        <SplashMark key={logo} logo={logo} appName={identity.appName} />

        {busy && <div aria-hidden="true" className={styles.loader}><span /></div>}
        <p className={notice ? styles.notice : styles.visuallyHidden} role={preview ? undefined : "status"}>
          {notice || identity.splashMessage.trim() || "Preparando a abertura do aplicativo…"}
        </p>

        {children}
        {onOpen && <button className={styles.primary} type="button" onClick={onOpen}>Abrir agora</button>}
        {onRetry && <button className={styles.secondary} type="button" onClick={onRetry}>Tentar novamente</button>}
      </div>
    </Surface>
  );
}
