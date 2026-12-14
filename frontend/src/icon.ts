import { library } from "@fortawesome/fontawesome-svg-core";
import { FontAwesomeIcon } from "@fortawesome/vue-fontawesome";

// Add Free Font Awesome Icons
// https://fontawesome.com/v7/search?ic=free&o=r
// In order to add an icon, you have to:
// 1) add the icon name in the import statement below;
// 2) add the icon name to the library.add() statement below.
import {
    faArrowLeft,
    faArrowRightFromBracket,
    faArrowRightToBracket,
    faCheck,
    faChevronDown,
    faCloudArrowUp,
    faCode,
    faFile,
    faFloppyDisk,
    faFolder,
    faGear,
    faHeadphones,
    faLayerGroup,
    faMagnifyingGlass,
    faMinus,
    faMusic,
    faPause,
    faPen,
    faPlay,
    faPlus,
    faPrint,
    faRepeat,
    faRotateLeft,
    faSliders,
    faStar,
    faStopwatch,
    faTrash,
    faVolumeHigh,
    faVolumeLow,
    faVolumeXmark,
    faWaveSquare,
    faXmark,
} from "@fortawesome/free-solid-svg-icons";
import { faStar as faStarRegular } from "@fortawesome/free-regular-svg-icons";

library.add([
    faFile,
    faFolder,
    faGear,
    faArrowRightFromBracket,
    faMinus,
    faPlus,
    faPlay,
    faPause,
    faCheck,
    faXmark,
    faArrowRightToBracket,
    faMagnifyingGlass,
    faSliders,
    faStar,
    faStarRegular,
    faArrowLeft,
    faPen,
    faTrash,
    faRepeat,
    faRotateLeft,
    faVolumeHigh,
    faVolumeLow,
    faVolumeXmark,
    faHeadphones,
    faMusic,
    faLayerGroup,
    faChevronDown,
    faStopwatch,
    faWaveSquare,
    faCloudArrowUp,
    faCode,
    faFloppyDisk,
    faPrint,
]);

export { FontAwesomeIcon };
