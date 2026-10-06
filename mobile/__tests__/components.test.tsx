import { fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { EmptyState, ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/TextInput";

test("loading, empty and error states render their default copy", async () => {
  await render(<><LoadingView /><EmptyState /><ErrorState /></>);
  expect(screen.getByText("Loading...")).toBeTruthy();
  expect(screen.getByText("No data available")).toBeTruthy();
  expect(screen.getByText("Something went wrong")).toBeTruthy();
  expect(screen.queryByText("Try Again")).toBeNull(); // no retry handler -> no button
});

test("error state retry button calls onRetry", async () => {
  const onRetry = jest.fn();
  await render(<ErrorState message="Server unavailable" onRetry={onRetry} />);
  await fireEvent.press(screen.getByText("Try Again"));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

test("buttons press, and disabled buttons don't", async () => {
  const onPress = jest.fn();
  await render(<><PrimaryButton title="Save" onPress={onPress} /><SecondaryButton title="Off" disabled onPress={onPress} /></>);
  await fireEvent.press(screen.getByText("Save"));
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Off" })).toBeDisabled();
});

test("text input renders label, takes text and shows its error", async () => {
  const onChangeText = jest.fn();
  await render(<TextInput label="Email" onChangeText={onChangeText} error="Required" />);
  await fireEvent.changeText(screen.getByLabelText("Email"), "a@b.co");
  expect(onChangeText).toHaveBeenCalledWith("a@b.co");
  expect(screen.getByText("Required")).toBeTruthy();
});

// A notched phone: status bar on top, gesture bar at the bottom.
const metrics = { frame: { x: 0, y: 0, width: 360, height: 740 }, insets: { top: 32, left: 0, right: 0, bottom: 24 } };

test("screen container scrolls by default", async () => {
  await render(<SafeAreaProvider initialMetrics={metrics}><ScreenContainer><PrimaryButton title="x" /></ScreenContainer></SafeAreaProvider>);
  expect(screen.getByTestId("screen-scroll")).toBeTruthy();
});
