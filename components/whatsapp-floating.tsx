"use client";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { X } from "lucide-react";
import { companyContact, createWhatsAppLink } from "../lib/company-contact";
import { trackWhatsAppClick } from "../lib/whatsapp-tracking";

export function WhatsAppFloating() {
  const [visible, setVisible] = useState(true);
  const pathname = usePathname();
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

  if (!visible || pathname.startsWith("/admin")) return null;

  return <aside className="whatsapp-card" aria-label="Atendimento pelo WhatsApp">
    <a
      className="whatsapp-card-link"
      href={createWhatsAppLink(companyContact.defaultMessage)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Iniciar atendimento pelo WhatsApp"
      onClick={() => trackWhatsAppClick({ buttonText: "Ícone flutuante do WhatsApp" })}
    >
      <span className="whatsapp-card-icon" aria-hidden="true"><img src={`${base}/icons/whatsapp.svg`} alt="" /></span>
      <span className="whatsapp-card-copy"><strong>Precisa de ajuda?</strong><small>Entre em contato com a nossa equipe pelo WhatsApp.</small></span>
    </a>
    <button type="button" className="whatsapp-card-close" onClick={() => setVisible(false)} aria-label="Fechar atendimento flutuante"><X /></button>
  </aside>;
}
