import { call, type Person } from "../ipc";

export const peopleList = () => call<Person[]>("people_list");
