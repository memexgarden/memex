import { useLogic } from "@/features/core/logic/use-logic";
import {
  VideoTranscriptionLogic,
  type VideoTranscriptionLogicDependencies,
} from "./logic";

/**
 * Runs the Logic behind the Memex buttons on social post videos. The buttons
 * are plain DOM (`video-action-buttons.ts`), because they stand on the page
 * before React loads.
 */
export const VideoTranscription = ({
  events,
  services,
  bgModules,
  globalLogic,
  siteButtons,
}: VideoTranscriptionLogicDependencies) => {
  useLogic({
    LogicClass: VideoTranscriptionLogic,
    deps: { events, services, bgModules, globalLogic, siteButtons },
  });
  return null;
};
