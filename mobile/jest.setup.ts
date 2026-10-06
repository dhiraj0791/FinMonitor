import { configure } from "@testing-library/react-native";

// findBy* / waitFor default to 1s, which a busy machine (e.g. Metro bundling alongside) can exceed.
configure({ asyncUtilTimeout: 5000 });
