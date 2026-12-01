import { MobileContactBar } from "@/components/home/ContactCta";

// Public website pages. The admin dashboard (/admin) shares the root layout but not this chrome.
export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <MobileContactBar />
    </>
  );
}
