import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CheckCircle, Info, CircleNotch, XCircle, Warning } from "@phosphor-icons/react"

// Avisos do app (sonner), no visual do tema atual e com ícones Phosphor
const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="dark"
      position="bottom-center"
      className="toaster group"
      icons={{
        success: <CheckCircle weight="fill" className="size-4 text-success" />,
        info: <Info weight="fill" className="size-4 text-highlight" />,
        warning: <Warning weight="fill" className="size-4 text-warning" />,
        error: <XCircle weight="fill" className="size-4 text-destructive" />,
        loading: <CircleNotch className="size-4 animate-spin" />,
      }}
      toastOptions={{ classNames: { toast: "chamfer-sm !glass !border-border !text-foreground !shadow-xl" } }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
