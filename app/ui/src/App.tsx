import { useApp } from "@/core/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { Login } from "./components/Login";
import { Sidebar } from "./components/Sidebar";
import { Home } from "./components/Home";
import { LivePanel } from "./components/LivePanel";
import { WatchPanel } from "./components/WatchPanel";
import { Picker } from "./components/Picker";
import { SettingsDialog } from "./components/SettingsDialog";
import { ThemeEditor } from "./components/ThemeEditor";
import { cn } from "@/lib/utils";

export function App() {
  const screen = useApp(s => s.screen), panel = useApp(s => s.panel), theater = useApp(s => s.theater);
  const side = useApp(s => s.settings.side), compact = useApp(s => s.settings.density === "compact");
  return (
    <TooltipProvider delayDuration={400}>
      {screen === "loading" && <div className="app-bg grid h-full place-items-center"><div className="spinner" /></div>}
      {screen === "login" && <Login />}
      {screen === "app" && (
        <div className={cn("app-bg grid h-full", theater ? "grid-cols-1" : compact ? "grid-cols-[230px_1fr]" : "grid-cols-[270px_1fr]",
          side === "right" && !theater && (compact ? "grid-cols-[1fr_230px]" : "grid-cols-[1fr_270px]"))}>
          {!theater && <div className={cn("min-h-0", side === "right" && "order-2")}><Sidebar /></div>}
          <main className="relative min-h-0 min-w-0">
            {panel === "home" && <Home />}
            {panel === "live" && <LivePanel />}
            {panel === "watch" && <WatchPanel />}
          </main>
        </div>
      )}
      <Picker />
      <SettingsDialog />
      <ThemeEditor />
      <Toaster />
    </TooltipProvider>
  );
}
