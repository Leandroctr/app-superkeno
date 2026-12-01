"use client";

import styles from "./native-splash.module.css";

type NotificationVipBannerProps = {
  state: "offer" | "permission" | "sync";
  onActivate: () => void;
  onDismiss: () => void;
};

export function NotificationVipBanner({ state, onActivate, onDismiss }: NotificationVipBannerProps) {
  return (
    <section aria-labelledby="vip-title" className={styles.vip}>
      <h2 id="vip-title">Clube VIP</h2>
      <p>Receba novidades e benefícios por notificação.</p>
      {state === "offer" && (
        <div className={styles.vipActions}>
          <button className={styles.primary} type="button" onClick={onActivate}>Ativar notificações</button>
          <button className={styles.secondary} type="button" onClick={onDismiss}>Agora não</button>
        </div>
      )}
    </section>
  );
}
