// "Ponte" de ícones: os componentes do shadcn/Dice UI importam ícones do lucide-react;
// aqui entregamos os equivalentes do Phosphor (identidade visual do Transmitada).
// O Vite aponta "lucide-react" para este arquivo (ver vite.config.ts).
import * as React from "react";
import {
  Warning, ClosedCaptioning, Check, CaretDown, CaretRight, CaretUp, CheckCircle, Circle, DownloadSimple, FastForward,
  Info, CircleNotch, CornersOut, CornersIn, XCircle, Pause, PictureInPicture, Eyedropper, Play, ArrowsClockwise,
  Repeat, Rewind, ArrowCounterClockwise, GearSix, Subtitles, SpeakerLow, SpeakerHigh, SpeakerSlash, X, DotsSixVertical, type IconProps,
} from "@phosphor-icons/react";

type P = IconProps & { size?: number | string };
const wrap = (Icon: React.ComponentType<IconProps>, extra?: Partial<IconProps>) => {
  const C = React.forwardRef<SVGSVGElement, P>((props, ref) => <Icon ref={ref as any} {...extra} {...props} />);
  C.displayName = "PhosphorIcon";
  return C;
};

export const AlertTriangleIcon = wrap(Warning);
export const TriangleAlertIcon = wrap(Warning);
export const CaptionsOffIcon = wrap(ClosedCaptioning);
export const CheckIcon = wrap(Check, { weight: "bold" });
export const ChevronDownIcon = wrap(CaretDown);
export const ChevronRightIcon = wrap(CaretRight);
export const ChevronUpIcon = wrap(CaretUp);
export const CircleCheckIcon = wrap(CheckCircle, { weight: "fill" });
export const CircleIcon = wrap(Circle, { weight: "fill" });
export const DownloadIcon = wrap(DownloadSimple);
export const FastForwardIcon = wrap(FastForward);
export const GripVerticalIcon = wrap(DotsSixVertical, { weight: "bold" });
export const InfoIcon = wrap(Info, { weight: "fill" });
export const Loader2Icon = wrap(CircleNotch);
export const Maximize2Icon = wrap(CornersOut);
export const Minimize2Icon = wrap(CornersIn);
export const OctagonXIcon = wrap(XCircle, { weight: "fill" });
export const PauseIcon = wrap(Pause, { weight: "fill" });
export const PictureInPicture2Icon = wrap(PictureInPicture, { weight: "fill" });
export const PictureInPictureIcon = wrap(PictureInPicture);
export const PipetteIcon = wrap(Eyedropper);
export const PlayIcon = wrap(Play, { weight: "fill" });
export const RefreshCcwIcon = wrap(ArrowsClockwise);
export const RepeatIcon = wrap(Repeat);
export const RewindIcon = wrap(Rewind);
export const RotateCcwIcon = wrap(ArrowCounterClockwise);
export const SettingsIcon = wrap(GearSix);
export const SubtitlesIcon = wrap(Subtitles);
export const Volume1Icon = wrap(SpeakerLow);
export const Volume2Icon = wrap(SpeakerHigh);
export const VolumeXIcon = wrap(SpeakerSlash);
export const XIcon = wrap(X);
