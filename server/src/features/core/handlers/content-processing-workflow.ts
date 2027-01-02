import type { ContentProcessingOperations } from "../../content-processing/types";

export type ContentProcessingWorkflow = {
  storeSavePayload: ContentProcessingOperations["storeSavePayload"];
  createSaveRequestTurn: ContentProcessingOperations["createSaveRequestTurn"];
  createContentProcessingRequest: ContentProcessingOperations["createContentProcessingRequest"];
  createImportItemTurn: ContentProcessingOperations["createImportItemTurn"];
  endOldContentProcessingRequests: ContentProcessingOperations["endOldContentProcessingRequests"];
  failCurrentContentProcessingStage: ContentProcessingOperations["failCurrentContentProcessingStage"];
  findActiveContentProcessingRequestForContentEntity: ContentProcessingOperations["findActiveContentProcessingRequestForContentEntity"];
  loadContentProcessingRequest: ContentProcessingOperations["loadContentProcessingRequest"];
  markContentProcessingPipelineCompleted: ContentProcessingOperations["markContentProcessingPipelineCompleted"];
  markContentProcessingStageCompleted: ContentProcessingOperations["markContentProcessingStageCompleted"];
  markContentProcessingStageFailed: ContentProcessingOperations["markContentProcessingStageFailed"];
  markContentProcessingStageFailedAndContinue: ContentProcessingOperations["markContentProcessingStageFailedAndContinue"];
  markContentProcessingStageRunning: ContentProcessingOperations["markContentProcessingStageRunning"];
  markContentProcessingStageSkipped: ContentProcessingOperations["markContentProcessingStageSkipped"];
  patchContentProcessingResult: ContentProcessingOperations["patchContentProcessingResult"];
  createFailedSaveRetryTurn: ContentProcessingOperations["createFailedSaveRetryTurn"];
  hasNewerSave: ContentProcessingOperations["hasNewerSave"];
  takeSharedSaveTags: ContentProcessingOperations["takeSharedSaveTags"];
  waitForContentProcessingStage: ContentProcessingOperations["waitForContentProcessingStage"];
};
