import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./App";
import { Toaster } from "react-hot-toast";
import { Provider } from "react-redux";
import store from "./redux/store";
import axios from "axios";
import { setupAxiosAuth } from "./utils/setupAxiosAuth";

// Purge any legacy localStorage access token from previous versions
try {
  localStorage.removeItem("token");
} catch {}

setupAxiosAuth(axios, store);

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    <Provider store={store}>
      <App />
      <Toaster />
    </Provider>
  </React.StrictMode>
);
