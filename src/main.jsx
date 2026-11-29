import React from "react";
import ReactDOM from "react-dom/client";

import App from "./App.jsx";
import FacultyDashboard from "./FacultyDashboard.jsx";

import "./index.css";
import "./faculty-dashboard.css";

const path = window.location.pathname;

const RootComponent =
  path === "/faculty" ? FacultyDashboard : App;

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <RootComponent />
  </React.StrictMode>
);