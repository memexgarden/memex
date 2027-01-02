import { Button } from "@/features/core/ui/coss/button";
import { CardFrameFooter } from "@/features/core/ui/coss/card";
import { Field, FieldError, FieldLabel } from "@/features/core/ui/coss/field";
import { Form } from "@/features/core/ui/coss/form";
import { Input } from "@/features/core/ui/coss/input";
import { useLogic } from "@/features/core/logic/use-logic";
import { WebInstanceSelectionLogic } from "./web-instance-selection-logic";

/** Footer of the auth card in a browser: goes to the sign-in page of another server. */
export function WebInstanceSelection() {
  const { logic, state } = useLogic({
    LogicClass: WebInstanceSelectionLogic,
    deps: {},
  });
  const { focusOriginInput } = logic;

  return (
    <CardFrameFooter>
      {state.isFormOpen ? (
        <Form
          errors={state.error ? { origin: state.error } : undefined}
          onSubmit={logic.submitForm}
          className="flex w-full flex-col gap-4"
        >
          <Field name="origin">
            <FieldLabel>Self-hosted server address</FieldLabel>
            <Input
              ref={focusOriginInput}
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="memex.example.com"
              value={state.originInput}
              onChange={(event) => logic.setOriginInput(event.target.value)}
            />
            <FieldError />
          </Field>
          <div className="flex gap-2">
            <Button
              type="button"
              onClick={logic.closeForm}
              variant="outline"
              className="flex-1"
            >
              Close
            </Button>
            <Button
              type="submit"
              disabled={state.originInput.trim().length === 0}
              className="flex-1"
            >
              Continue
            </Button>
          </div>
        </Form>
      ) : (
        <div className="flex gap-2">
          <Button
            onClick={logic.openForm}
            variant="ghost"
            size="sm"
            className="flex-1"
          >
            Self-hosted?
          </Button>
          {state.isCloudOffered && (
            <Button
              onClick={logic.openCloud}
              variant="ghost"
              size="sm"
              className="flex-1"
            >
              Use Memex Cloud
            </Button>
          )}
        </div>
      )}
    </CardFrameFooter>
  );
}
